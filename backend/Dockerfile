FROM node:22-bookworm-slim
WORKDIR /app/backend
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
RUN mkdir -p /app/keys && chown -R node:node /app/keys dist
USER node
CMD ["node", "dist/main.js"]
