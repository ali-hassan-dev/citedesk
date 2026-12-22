"""The embedder against the official model, and its contract.

The reference embeddings in fixtures/embedding-reference.json were made once
with sentence-transformers in a throwaway environment (it is never a
dependency), following the model card: CLS pooling, normalized.
"""

from __future__ import annotations

import json
import math
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from ingest.embeddings import DIMENSIONS, QUERY_INSTRUCTION, OnnxEmbedder, get_embedder, model_id_for
from ingest.model_files import MODEL_REVISION

REFERENCE = json.loads((Path(__file__).parent / "fixtures" / "embedding-reference.json").read_text("utf-8"))
MINIMUM_COSINE = {"fp32": 0.999, "int8": 0.98}


def cosine(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


def embed(embedder: OnnxEmbedder, item: dict[str, Any]) -> list[float]:
    if item["kind"] == "query":
        return embedder.embed_query(item["text"])
    return embedder.embed_passages([item["text"]])[0]


def test_model_ids_name_the_model_revision_and_precision() -> None:
    assert model_id_for("int8") == f"BAAI/bge-small-en-v1.5@{MODEL_REVISION}:int8"


def test_an_unknown_precision_is_refused() -> None:
    with pytest.raises(ValueError, match="precision"):
        OnnxEmbedder(Path("unused"), precision="int4")


def test_the_reference_was_made_from_the_pinned_revision() -> None:
    assert REFERENCE["revision"] == MODEL_REVISION
    assert REFERENCE["query_instruction"] == QUERY_INSTRUCTION


@pytest.fixture(scope="module", params=["fp32", "int8"])
def embedder(request: pytest.FixtureRequest, model_dir: Path) -> OnnxEmbedder:
    return OnnxEmbedder(model_dir, precision=request.param)


@pytest.mark.requires_onnx
@pytest.mark.parametrize("index", range(len(REFERENCE["items"])))
def test_embeddings_match_the_official_model(embedder: OnnxEmbedder, index: int) -> None:
    item = REFERENCE["items"][index]
    precision = embedder.model_id.rsplit(":", 1)[1]
    assert cosine(embed(embedder, item), item["embedding"]) >= MINIMUM_COSINE[precision]


@pytest.mark.requires_onnx
def test_embeddings_have_384_numbers_and_length_one(embedder: OnnxEmbedder) -> None:
    [vector] = embedder.embed_passages(["Tents keep you dry."])
    assert len(vector) == DIMENSIONS
    assert math.isclose(math.sqrt(sum(x * x for x in vector)), 1.0, abs_tol=1e-5)


@pytest.mark.requires_onnx
def test_only_queries_get_the_instruction(embedder: OnnxEmbedder) -> None:
    question = "How long does shipping take?"
    [with_prefix, plain] = embedder.embed_passages([QUERY_INSTRUCTION + question, question])
    assert cosine(embedder.embed_query(question), with_prefix) > 0.9999
    assert cosine(embedder.embed_query(question, instruction=False), plain) > 0.9999
    assert cosine(with_prefix, plain) < 0.999


@pytest.mark.requires_onnx
def test_a_batch_gives_each_text_its_own_embedding_in_order(embedder: OnnxEmbedder) -> None:
    texts = ["Short.", "A much longer sentence about waterproof tents and how to care for them.", "Medium text here."]
    together = embedder.embed_passages(texts)
    for text, vector in zip(texts, together, strict=True):
        assert cosine(vector, embedder.embed_passages([text])[0]) > 0.9999


@pytest.mark.requires_onnx
def test_token_counts_include_cls_and_sep(embedder: OnnxEmbedder) -> None:
    assert embedder.count_tokens("tent") == 3
    assert embedder.count_tokens("") == 2
    # No truncation when counting: long texts report their real length.
    assert embedder.count_tokens("tent " * 600) == 602


@pytest.mark.requires_onnx
def test_texts_over_512_tokens_are_cut_off_not_refused(embedder: OnnxEmbedder) -> None:
    [vector] = embedder.embed_passages(["tent " * 600])
    assert len(vector) == DIMENSIONS


@pytest.mark.requires_onnx
def test_one_embedder_is_kept_per_process(model_dir: Path) -> None:
    assert get_embedder(model_dir, "int8") is get_embedder(model_dir, "int8")


def test_onnx_runtime_telemetry_is_off_before_it_loads() -> None:
    check = (
        "import os, sys; import ingest.embeddings; "
        "print(os.environ['ORT_DISABLE_TELEMETRY'], 'onnxruntime' in sys.modules)"
    )
    clean = {name: value for name, value in os.environ.items() if name != "ORT_DISABLE_TELEMETRY"}
    command = [sys.executable, "-c", check]
    result = subprocess.run(command, env=clean, capture_output=True, text=True, check=True)  # noqa: S603 (our own code)
    assert result.stdout.split() == ["1", "False"]
