"""Downloads the embedding model and makes its int8 copy.

Run it as `python -m ingest.model_files`. Vercel runs it as the build step,
`just setup` runs it on your computer, and CI and the Dockerfile run it too.

Every file is pinned twice: by the model repository's commit, and by its
SHA-256. A file that doesn't match is never used. If Hugging Face can't be
reached, the same files come from a GitHub Release on the CiteDesk repo,
checked against the same SHA-256.

The int8 copy is made here with ONNX Runtime's dynamic quantization, and its
SHA-256 is pinned too, so every build serves exactly the same bytes.

The model is BAAI/bge-small-en-v1.5, released under the MIT licence.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sys
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import httpx

MODEL_NAME = "BAAI/bge-small-en-v1.5"
MODEL_REVISION = "5c38ec7c405ec4b44b94cc5a9bb96e735b38267a"
MODEL_SLUG = "bge-small-en-v1.5"

HUGGING_FACE = f"https://huggingface.co/{MODEL_NAME}/resolve/{MODEL_REVISION}/"
MIRROR = f"https://github.com/ali-hassan-dev/citedesk/releases/download/model-{MODEL_SLUG}-{MODEL_REVISION[:7]}/"

DEFAULT_DIR = Path(__file__).resolve().parent.parent / "models" / MODEL_SLUG
TIMEOUT = httpx.Timeout(120.0, connect=10.0)


@dataclass(frozen=True, slots=True)
class PinnedFile:
    """A file from the model repository, pinned by its SHA-256."""

    remote_path: str
    local_name: str
    sha256: str


TOKENIZER = PinnedFile(
    "tokenizer.json",
    "tokenizer.json",
    "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
)
FP32_MODEL = PinnedFile(
    "onnx/model.onnx",
    "model-fp32.onnx",
    "828e1496d7fabb79cfa4dcd84fa38625c0d3d21da474a00f08db0f559940cf35",
)
INT8_NAME = "model-int8.onnx"
INT8_SHA256 = "6c09b0019d2f72058c72f39ca5b4f19e79edd65dbe944921c7395b74ddaeec43"


class ModelFileError(Exception):
    """A model file couldn't be downloaded or didn't match its pinned SHA-256."""


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def is_present(path: Path, sha256: str) -> bool:
    return path.is_file() and sha256_of(path) == sha256


def fetch(file: PinnedFile, directory: Path, *, sources: Sequence[str] = (HUGGING_FACE, MIRROR)) -> Path:
    """Make sure the pinned file is in `directory`, downloading it if needed."""
    target = directory / file.local_name
    if is_present(target, file.sha256):
        return target
    directory.mkdir(parents=True, exist_ok=True)
    problems: list[str] = []
    for base in sources:
        url = base + (file.remote_path if base == HUGGING_FACE else file.local_name)
        try:
            _download(url, target, file.sha256)
        except ModelFileError as error:
            problems.append(f"{url}: {error}")
            continue
        return target
    raise ModelFileError(f"Could not get {file.local_name}. " + " | ".join(problems))


def _download(url: str, target: Path, sha256: str) -> None:
    """Download to a temporary file, check the SHA-256, then move it into place."""
    digest = hashlib.sha256()
    handle, temporary = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.")
    try:
        with os.fdopen(handle, "wb") as out, httpx.stream("GET", url, follow_redirects=True, timeout=TIMEOUT) as response:
            if response.status_code != 200:
                raise ModelFileError(f"HTTP {response.status_code}")
            for block in response.iter_bytes():
                digest.update(block)
                out.write(block)
        if digest.hexdigest() != sha256:
            raise ModelFileError(f"SHA-256 mismatch: got {digest.hexdigest()}")
        os.replace(temporary, target)
    except httpx.HTTPError as error:
        raise ModelFileError(type(error).__name__) from error
    finally:
        Path(temporary).unlink(missing_ok=True)


def make_int8(fp32: Path, directory: Path, expected_sha256: str = INT8_SHA256) -> Path:
    """Quantize the fp32 model to int8 and check the result against its pin."""
    target = directory / INT8_NAME
    if is_present(target, expected_sha256):
        return target
    # Imported here: only the build step needs the quantization tools.
    from onnxruntime.quantization import QuantType, quantize_dynamic  # noqa: PLC0415

    handle, temporary = tempfile.mkstemp(dir=directory, prefix=f".{INT8_NAME}.", suffix=".onnx")
    os.close(handle)
    try:
        quantize_dynamic(fp32, temporary, weight_type=QuantType.QInt8)
        actual = sha256_of(Path(temporary))
        if actual != expected_sha256:
            raise ModelFileError(f"The int8 model's SHA-256 is {actual}, expected {expected_sha256}.")
        os.replace(temporary, target)
    finally:
        Path(temporary).unlink(missing_ok=True)
    return target


def prepare(directory: Path, *, precisions: Sequence[str], keep_fp32: bool) -> list[Path]:
    """Get the tokenizer and the requested model precisions into `directory`."""
    ready = [fetch(TOKENIZER, directory)]
    fp32 = fetch(FP32_MODEL, directory)
    if "int8" in precisions:
        ready.append(make_int8(fp32, directory))
    if "fp32" in precisions or keep_fp32:
        ready.append(fp32)
    else:
        fp32.unlink()
    return ready


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dir", type=Path, default=Path(os.environ.get("INGEST_MODEL_DIR") or DEFAULT_DIR))
    parser.add_argument(
        "--precision",
        choices=["int8", "fp32", "both"],
        default="int8",
        help="which model files to keep (default: int8, what production serves)",
    )
    args = parser.parse_args(argv)
    precisions = ["int8", "fp32"] if args.precision == "both" else [args.precision]
    try:
        for path in prepare(args.dir, precisions=precisions, keep_fp32=False):
            print(f"{path.name}: ready ({path.stat().st_size / 1024 / 1024:.1f} MB)")
    except ModelFileError as error:
        print(f"Model files: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
