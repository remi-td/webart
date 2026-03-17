FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY server.js ./
COPY public/ ./public/

RUN mkdir -p /app/data/sites /app/data/metadata

EXPOSE 8080

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/app/data

CMD ["node", "server.js"]
