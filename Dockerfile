FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DOLPHIN_DATABASE=/app/.data/game.sqlite

RUN mkdir -p /app/.data && chown node:node /app/.data
COPY package.json server.mjs ./
COPY src ./src
COPY public ./public
COPY drizzle ./drizzle

USER node
EXPOSE 3000
CMD ["node", "server.mjs"]
