
FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY bot.js learner.py ./
COPY kiko_knowledge.json ./

ENV NODE_ENV=production

CMD ["npm", "start"]
