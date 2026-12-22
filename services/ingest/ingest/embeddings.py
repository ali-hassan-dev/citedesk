"""Turns text into embeddings: 384 numbers that capture what a text means.

The model is BAAI/bge-small-en-v1.5 (MIT licence), run by ONNX Runtime inside
this service. No outside service ever sees the text.

Following the model card exactly:
  * the [CLS] token's output is the embedding ("CLS pooling", not the mean);
  * every embedding is scaled to length 1 ("L2-normalized"), so cosine
    similarity is a plain dot product;
  * a search question gets an instruction in front of it; document sections
    never do.

Everything else uses the Embedder protocol, so changing models is a setting
plus a re-index.
"""

from __future__ import annotations

import os
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol

import numpy as np

from ingest.model_files import DEFAULT_DIR, FP32_MODEL, INT8_NAME, MODEL_NAME, MODEL_REVISION, TOKENIZER, find_model_dir

if TYPE_CHECKING:
    from tokenizers import CompiledTokenizer

QUERY_INSTRUCTION = "Represent this sentence for searching relevant passages: "
DIMENSIONS = 384
MAX_TOKENS = 512
PRECISIONS = ("int8", "fp32")


class Embedder(Protocol):
    """What the rest of the service needs from an embedding model."""

    @property
    def model_id(self) -> str:
        """Name, revision and precision. Stored with every indexing run."""
        ...

    def count_tokens(self, text: str) -> int:
        """Tokens the model reads for `text`, including [CLS] and [SEP]."""
        ...

    def embed_passages(self, texts: Sequence[str]) -> list[list[float]]: ...

    def embed_query(self, text: str, *, instruction: bool = True) -> list[float]: ...


@dataclass(frozen=True, slots=True)
class ModelId:
    name: str
    revision: str
    precision: str

    def __str__(self) -> str:
        return f"{self.name}@{self.revision}:{self.precision}"


def model_id_for(precision: str) -> str:
    return str(ModelId(MODEL_NAME, MODEL_REVISION, precision))


class OnnxEmbedder:
    """bge-small-en-v1.5 on ONNX Runtime.

    `threads=1` because a Vercel Hobby function has one vCPU, and so CPU time
    measured on a laptop compares with what Vercel bills.

    `batch_size=1` embeds one text at a time. It was the fastest in our
    measurements (no work spent on padding), and the int8 model needs it:
    int8 picks its number scale from the whole batch, so batching made a
    text's embedding depend on its neighbours (cosine 0.990 instead of 1).
    """

    def __init__(
        self,
        directory: Path = DEFAULT_DIR,
        *,
        precision: str = "int8",
        threads: int = 1,
        batch_size: int = 1,
    ) -> None:
        if precision not in PRECISIONS:
            raise ValueError(f"precision must be one of {PRECISIONS}")
        # Imported here so the rest of the service still runs where ONNX
        # Runtime has no build yet (Python 3.15).
        import onnxruntime
        from tokenizers import Tokenizer

        model_file = directory / (INT8_NAME if precision == "int8" else FP32_MODEL.local_name)
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        self._session = onnxruntime.InferenceSession(
            str(model_file), sess_options=options, providers=["CPUExecutionProvider"]
        )
        self._tokenizer: CompiledTokenizer = Tokenizer.from_file(str(directory / TOKENIZER.local_name)).compile()
        self._model_id = model_id_for(precision)
        self._batch_size = batch_size

    @property
    def model_id(self) -> str:
        return self._model_id

    def count_tokens(self, text: str) -> int:
        return len(self._tokenizer.encode(text, truncation=None, padding=None))

    def embed_passages(self, texts: Sequence[str]) -> list[list[float]]:
        # Similar lengths in one batch means less padding to compute.
        order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
        vectors: list[list[float]] = [[] for _ in texts]
        for start in range(0, len(order), self._batch_size):
            batch = order[start : start + self._batch_size]
            for index, vector in zip(batch, self._run([texts[i] for i in batch]), strict=True):
                vectors[index] = vector
        return vectors

    def embed_query(self, text: str, *, instruction: bool = True) -> list[float]:
        return self._run([(QUERY_INSTRUCTION + text) if instruction else text])[0]

    def _run(self, texts: Sequence[str]) -> list[list[float]]:
        from tokenizers import Padding, Truncation

        encodings = self._tokenizer.encode_batch(
            list(texts),
            padding=Padding(pad_id=0, pad_token="[PAD]"),  # noqa: S106  a token's name, not a password
            truncation=Truncation(MAX_TOKENS),
        )
        inputs: dict[str, Any] = {
            "input_ids": np.array([e.ids for e in encodings], dtype=np.int64),
            "attention_mask": np.array([e.attention_mask for e in encodings], dtype=np.int64),
            "token_type_ids": np.array([e.type_ids for e in encodings], dtype=np.int64),
        }
        (hidden,) = self._session.run(["last_hidden_state"], inputs)
        cls = np.asarray(hidden)[:, 0, :]
        norms = np.linalg.norm(cls, axis=1, keepdims=True)
        normalized = cls / np.maximum(norms, 1e-12)
        return [[float(x) for x in row] for row in normalized]


_cached: dict[tuple[str, str], OnnxEmbedder] = {}


def get_embedder(directory: Path | None = None, precision: str | None = None) -> OnnxEmbedder:
    """One embedder per process: loading the model takes about a second."""
    directory = directory or find_model_dir()
    precision = precision or os.environ.get("INGEST_EMBEDDING_PRECISION") or "int8"
    key = (str(directory), precision)
    if key not in _cached:
        _cached[key] = OnnxEmbedder(directory, precision=precision)
    return _cached[key]
