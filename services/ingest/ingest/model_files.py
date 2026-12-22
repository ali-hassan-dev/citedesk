"""Downloads the embedding model and makes its int8 copy.

Run it as `python -m ingest.model_files`. Vercel runs it as the build step,
`just setup` runs it on your computer, and CI and the Dockerfile run it too.

Every file is pinned twice: by the model repository's commit, and by its
SHA-256. A file that doesn't match is never used. If Hugging Face can't be
reached, the same files come from a GitHub Release on the CiteDesk repo,
checked against the same SHA-256.

The int8 copy is made here with ONNX Runtime's dynamic quantization:
unsigned 8-bit weights, one scale per channel. Plain signed int8 lost too
much accuracy (cosine 0.979 against the official model on a test sentence);
this setting keeps every test sentence at 0.995 or better. Its SHA-256 is
pinned too, so every build serves exactly the same bytes.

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
INT8_SHA256 = "314c150e6712fadefd861b3c865b81a190a6296bfd7675c3cb192ae4c4a0e716"


class ModelFileError(Exception):
    """A model file couldn't be downloaded or didn't match its pinned SHA-256."""


def find_model_dir() -> Path:
    """Where the service reads the model files: INGEST_MODEL_DIR when set,
    else next to the source code, else under the current directory (how
    Vercel lays out a deployment)."""
    configured = os.environ.get("INGEST_MODEL_DIR")
    if configured:
        return Path(configured)
    for candidate in (DEFAULT_DIR, Path.cwd() / "models" / MODEL_SLUG):
        if (candidate / TOKENIZER.local_name).is_file():
            return candidate
    return DEFAULT_DIR


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def is_present(path: Path, sha256: str) -> bool:
    return path.is_file() and sha256_of(path) == sha256


def fetch(
    file: PinnedFile,
    directory: Path,
    *,
    sources: Sequence[str] = (HUGGING_FACE, MIRROR),
    client: httpx.Client | None = None,
) -> Path:
    """Make sure the pinned file is in `directory`, downloading it if needed."""
    target = directory / file.local_name
    if is_present(target, file.sha256):
        return target
    directory.mkdir(parents=True, exist_ok=True)
    problems: list[str] = []
    for base in sources:
        url = base + (file.remote_path if base == HUGGING_FACE else file.local_name)
        try:
            if client is not None:
                _download(client, url, target, file.sha256)
            else:
                with httpx.Client(follow_redirects=True, timeout=TIMEOUT) as http:
                    _download(http, url, target, file.sha256)
        except ModelFileError as error:
            problems.append(f"{url}: {error}")
            continue
        return target
    raise ModelFileError(f"Could not get {file.local_name}. " + " | ".join(problems))


def _download(http: httpx.Client, url: str, target: Path, sha256: str) -> None:
    """Download to a temporary file, check the SHA-256, then move it into place."""
    digest = hashlib.sha256()
    handle, temporary = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.")
    try:
        with (
            os.fdopen(handle, "wb") as out,
            http.stream("GET", url) as response,
        ):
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
    from onnxruntime.quantization import QuantType, quantize_dynamic

    handle, temporary = tempfile.mkstemp(dir=directory, prefix=f".{INT8_NAME}.", suffix=".onnx")
    os.close(handle)
    try:
        quantize_dynamic(fp32, temporary, weight_type=QuantType.QUInt8, per_channel=True)
        actual = sha256_of(Path(temporary))
        if actual != expected_sha256:
            raise ModelFileError(f"The int8 model's SHA-256 is {actual}, expected {expected_sha256}.")
        os.replace(temporary, target)
    finally:
        Path(temporary).unlink(missing_ok=True)
    return target


def prepare(directory: Path, *, precisions: Sequence[str], client: httpx.Client | None = None) -> list[Path]:
    """Get the tokenizer and the requested model precisions into `directory`.

    The fp32 file is only downloaded when it's asked for or the int8 copy has
    to be made, and is deleted afterwards unless it was asked for.
    """
    ready = [fetch(TOKENIZER, directory, client=client)]
    if "int8" in precisions:
        int8 = directory / INT8_NAME
        if not is_present(int8, INT8_SHA256):
            make_int8(fetch(FP32_MODEL, directory, client=client), directory)
        ready.append(int8)
    if "fp32" in precisions:
        ready.append(fetch(FP32_MODEL, directory, client=client))
    else:
        (directory / FP32_MODEL.local_name).unlink(missing_ok=True)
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
        for path in prepare(args.dir, precisions=precisions):
            print(f"{path.name}: ready ({path.stat().st_size / 1024 / 1024:.1f} MB)")
    except ModelFileError as error:
        print(f"Model files: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
