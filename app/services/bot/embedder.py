"""Local multilingual sentence embeddings: multilingual-e5-small, int8 ONNX, CPU only.

The model is free, needs no API key or network at run time, and handles Hindi/Hinglish. It is
loaded lazily on first use, so only the worker (which answers and ingests) pays its ~400 MB;
the API process never imports onnxruntime.
"""

import threading
from pathlib import Path
from typing import Literal, Protocol

import numpy as np

from app.core.config import get_settings

DIM = 384
MAX_TOKENS = 512
BATCH = 32

Kind = Literal["query", "passage"]


class Embedder(Protocol):
    def embed(self, texts: list[str], kind: Kind) -> np.ndarray:
        """Return one L2-normalised float32 row per text."""
        ...


class OnnxE5Embedder:
    def __init__(self, model_dir: Path) -> None:
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self._tokenizer = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
        self._tokenizer.enable_truncation(max_length=MAX_TOKENS)
        self._tokenizer.enable_padding()
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        self._session = ort.InferenceSession(
            str(model_dir / "model_quantized.onnx"), options, providers=["CPUExecutionProvider"]
        )
        self._input_names = {i.name for i in self._session.get_inputs()}

    def embed(self, texts: list[str], kind: Kind) -> np.ndarray:
        if not texts:
            return np.zeros((0, DIM), dtype=np.float32)
        rows: list[np.ndarray] = []
        for start in range(0, len(texts), BATCH):
            # e5 expects "query: " / "passage: " prefixes.
            encoded = self._tokenizer.encode_batch(
                [f"{kind}: {t}" for t in texts[start : start + BATCH]]
            )
            ids = np.array([e.ids for e in encoded], dtype=np.int64)
            mask = np.array([e.attention_mask for e in encoded], dtype=np.int64)
            feeds = {"input_ids": ids, "attention_mask": mask}
            if "token_type_ids" in self._input_names:
                feeds["token_type_ids"] = np.zeros_like(ids)
            hidden = self._session.run(None, feeds)[0]
            weights = mask[..., None].astype(np.float32)
            pooled = (hidden * weights).sum(axis=1) / np.clip(weights.sum(axis=1), 1e-9, None)
            pooled /= np.linalg.norm(pooled, axis=1, keepdims=True) + 1e-12
            rows.append(pooled.astype(np.float32))
        return np.vstack(rows)


_lock = threading.Lock()
_embedder: Embedder | None = None


def get_embedder() -> Embedder:
    global _embedder
    if _embedder is None:
        with _lock:
            if _embedder is None:
                model_dir = Path(get_settings().EMBEDDING_MODEL_DIR)
                if not (model_dir / "model_quantized.onnx").exists():
                    raise RuntimeError(f"Embedding model not found in {model_dir}")
                _embedder = OnnxE5Embedder(model_dir)
    return _embedder


def set_embedder(embedder: Embedder | None) -> None:
    """Swap the embedder (tests use a small deterministic fake)."""
    global _embedder
    _embedder = embedder


def to_bytes(vectors: np.ndarray) -> bytes:
    return np.ascontiguousarray(vectors, dtype=np.float32).tobytes()


def from_bytes(blob: bytes) -> np.ndarray:
    return np.frombuffer(blob, dtype=np.float32).reshape(-1, DIM)
