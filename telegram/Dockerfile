# HelpAssist Telegram service: Python + Telethon (Telegram's official app API, as a logged-in account).
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY lib.py server.py ./

RUN useradd --create-home --uid 1001 tg && mkdir -p /data && chown -R tg:tg /data /app
USER tg
VOLUME ["/data"]
EXPOSE 4200
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/health' % (os.environ.get('TELEGRAM_PORT') or 4200), timeout=4)"
CMD ["python", "server.py"]
