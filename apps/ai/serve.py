"""Start the AI service: python serve.py  (HOST defaults to 127.0.0.1, PORT to 8790).

Refuses to start on a non-loopback HOST unless AI_SERVICE_TOKEN is set. Access logs are off: nothing about requests
(paths with ids, bodies) is written to logs.
"""
import os

import uvicorn

from app.main import check_startup

if __name__ == "__main__":
    host = os.environ.get("HOST", "127.0.0.1")
    check_startup(host)
    uvicorn.run("app.main:app", host=host, port=int(os.environ.get("PORT", "8790")), access_log=False, log_level="warning",
                proxy_headers=False, server_header=False)
