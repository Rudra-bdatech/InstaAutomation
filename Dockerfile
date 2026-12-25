# Stage 1: Build React Frontend Console
FROM node:22-alpine AS frontend-builder
WORKDIR /frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Production Python FastAPI + ARQ Runtime
FROM python:3.12-slim AS runtime
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# System dependencies for asyncpg / build tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies
COPY pyproject.toml requirements.lock ./
RUN pip install --upgrade pip && pip install -c requirements.lock .

# Chatbot embedding model (multilingual-e5-small, int8 ONNX), pinned and checksum-verified.
ARG E5_REVISION=761b726dd34fb83930e26aab4e9ac3899aa1fa78
RUN mkdir -p /app/models/e5-small && cd /app/models/e5-small \
    && base="https://huggingface.co/Xenova/multilingual-e5-small/resolve/${E5_REVISION}" \
    && curl -fsSL -o model_quantized.onnx "${base}/onnx/model_quantized.onnx" \
    && curl -fsSL -o tokenizer.json "${base}/tokenizer.json" \
    && echo "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193  model_quantized.onnx" | sha256sum -c - \
    && echo "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39  tokenizer.json" | sha256sum -c -

# Copy backend code & Alembic migrations
COPY alembic.ini ./
COPY alembic/ ./alembic/
COPY app/ ./app/

# Copy compiled frontend SPA into app/static
COPY --from=frontend-builder /frontend/dist ./app/static

# Non-root user for security. The app's files stay root's, so a break-in can't change them.
RUN useradd -m -u 1000 appuser
USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:8000/health || exit 1

CMD ["sh", "-c", "alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 2 --ws-max-size 65536 --no-server-header"]
