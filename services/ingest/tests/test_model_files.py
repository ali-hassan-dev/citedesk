from __future__ import annotations

import hashlib
from pathlib import Path

import httpx
import pytest

from ingest import model_files
from ingest.model_files import HUGGING_FACE, MIRROR, ModelFileError, PinnedFile, fetch, main, prepare

CONTENT = b"pretend model weights"
FILE = PinnedFile("onnx/model.onnx", "model-fp32.onnx", hashlib.sha256(CONTENT).hexdigest())


class Server:
    """Serves CONTENT at the given URLs and records every request."""

    def __init__(self, files: dict[str, bytes], *, status: int = 200) -> None:
        self.files = files
        self.status = status
        self.requests: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.requests.append(url)
        if url not in self.files:
            return httpx.Response(404)
        return httpx.Response(self.status, content=self.files[url])

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self.handler))


def test_files_come_from_hugging_face_at_the_pinned_commit(tmp_path: Path) -> None:
    server = Server({HUGGING_FACE + "onnx/model.onnx": CONTENT})
    path = fetch(FILE, tmp_path, client=server.client())
    assert path.read_bytes() == CONTENT
    assert server.requests == [HUGGING_FACE + "onnx/model.onnx"]
    assert "5c38ec7c405ec4b44b94cc5a9bb96e735b38267a" in HUGGING_FACE


def test_the_github_release_is_the_fallback(tmp_path: Path) -> None:
    server = Server({MIRROR + "model-fp32.onnx": CONTENT})
    fetch(FILE, tmp_path, client=server.client())
    assert server.requests == [HUGGING_FACE + "onnx/model.onnx", MIRROR + "model-fp32.onnx"]


def test_a_file_that_does_not_match_its_hash_is_never_kept(tmp_path: Path) -> None:
    server = Server({HUGGING_FACE + "onnx/model.onnx": b"tampered", MIRROR + "model-fp32.onnx": b"tampered"})
    with pytest.raises(ModelFileError, match="SHA-256 mismatch"):
        fetch(FILE, tmp_path, client=server.client())
    assert list(tmp_path.iterdir()) == []


def test_network_errors_are_reported(tmp_path: Path) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=request)

    with (
        httpx.Client(transport=httpx.MockTransport(refuse)) as client,
        pytest.raises(ModelFileError, match="ConnectError"),
    ):
        fetch(FILE, tmp_path, client=client)


def test_a_file_already_in_place_is_not_downloaded_again(tmp_path: Path) -> None:
    (tmp_path / FILE.local_name).write_bytes(CONTENT)
    server = Server({})
    fetch(FILE, tmp_path, client=server.client())
    assert server.requests == []


def fake_pins(monkeypatch: pytest.MonkeyPatch) -> Server:
    tokenizer = PinnedFile("tokenizer.json", "tokenizer.json", hashlib.sha256(b"vocab").hexdigest())
    monkeypatch.setattr(model_files, "TOKENIZER", tokenizer)
    monkeypatch.setattr(model_files, "FP32_MODEL", FILE)
    monkeypatch.setattr(model_files, "INT8_SHA256", hashlib.sha256(b"small weights").hexdigest())
    return Server({HUGGING_FACE + "tokenizer.json": b"vocab", HUGGING_FACE + "onnx/model.onnx": CONTENT})


def test_with_the_int8_copy_in_place_the_fp32_file_is_not_downloaded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    server = fake_pins(monkeypatch)
    (tmp_path / model_files.INT8_NAME).write_bytes(b"small weights")
    ready = prepare(tmp_path, precisions=["int8"], client=server.client())
    assert [p.name for p in ready] == ["tokenizer.json", "model-int8.onnx"]
    assert server.requests == [HUGGING_FACE + "tokenizer.json"]


def test_fp32_is_kept_only_when_asked_for(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    server = fake_pins(monkeypatch)
    (tmp_path / model_files.INT8_NAME).write_bytes(b"small weights")
    (tmp_path / FILE.local_name).write_bytes(CONTENT)
    prepare(tmp_path, precisions=["fp32"], client=server.client())
    assert (tmp_path / FILE.local_name).exists()
    prepare(tmp_path, precisions=["int8"], client=server.client())
    assert not (tmp_path / FILE.local_name).exists()


@pytest.mark.requires_onnx
def test_an_int8_copy_that_does_not_match_its_pin_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_quantize(_source: object, target: str, **_: object) -> None:
        Path(target).write_bytes(b"different weights")

    monkeypatch.setattr("onnxruntime.quantization.quantize_dynamic", fake_quantize)
    with pytest.raises(ModelFileError, match="int8 model's SHA-256"):
        model_files.make_int8(tmp_path / "fp32.onnx", tmp_path, expected_sha256="0" * 64)
    assert list(tmp_path.iterdir()) == []


@pytest.mark.requires_onnx
def test_a_matching_int8_copy_is_moved_into_place(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_quantize(_source: object, target: str, **_: object) -> None:
        Path(target).write_bytes(b"small weights")

    monkeypatch.setattr("onnxruntime.quantization.quantize_dynamic", fake_quantize)
    path = model_files.make_int8(tmp_path / "fp32.onnx", tmp_path, hashlib.sha256(b"small weights").hexdigest())
    assert path.read_bytes() == b"small weights"


def test_the_command_reports_success_and_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def works(directory: Path, *, precisions: list[str]) -> list[Path]:
        path = directory / "tokenizer.json"
        path.write_bytes(b"x" * 1024 * 1024)
        return [path]

    monkeypatch.setattr(model_files, "prepare", works)
    assert main(["--dir", str(tmp_path)]) == 0
    assert "tokenizer.json: ready (1.0 MB)" in capsys.readouterr().out

    def fails(directory: Path, *, precisions: list[str]) -> list[Path]:
        raise ModelFileError("offline")

    monkeypatch.setattr(model_files, "prepare", fails)
    assert main(["--dir", str(tmp_path), "--precision", "both"]) == 1
    assert "Model files: offline" in capsys.readouterr().err


def test_the_model_folder_can_be_set_found_next_to_the_code_or_under_the_current_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("INGEST_MODEL_DIR", str(tmp_path / "chosen"))
    assert model_files.find_model_dir() == tmp_path / "chosen"

    monkeypatch.delenv("INGEST_MODEL_DIR")
    monkeypatch.setattr(model_files, "DEFAULT_DIR", tmp_path / "missing")
    monkeypatch.chdir(tmp_path)
    assert model_files.find_model_dir() == tmp_path / "missing"

    deployed = tmp_path / "models" / model_files.MODEL_SLUG
    deployed.mkdir(parents=True)
    (deployed / "tokenizer.json").write_text("{}")
    assert model_files.find_model_dir() == deployed
