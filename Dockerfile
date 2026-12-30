FROM node:24-bookworm-slim

WORKDIR /app
ENV HOST=0.0.0.0 DATA_DIR=/data

COPY ["BT Tiles/", "BT Tiles/"]
COPY backend/package.json backend/server.js backend/storage.js ./backend/

CMD ["node", "backend/server.js"]
