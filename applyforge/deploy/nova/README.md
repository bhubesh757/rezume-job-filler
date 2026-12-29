# ApplyForge on a home server

On the server, in this project folder:

    make env
    docker compose -f docker-compose.yml -f deploy/nova/compose.yaml up -d --build

On the Mac, keep this running while you use the extension (it expects the API on localhost:8000):

    ssh -N -L 8000:127.0.0.1:8200 USER@SERVER

Set `CORS_EXTENSION_IDS` in `.env` to your extension's id from chrome://extensions.
