FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
RUN mkdir -p /app/object-data /app/keys && chown node:node /app/object-data /app/keys
USER node
CMD ["node", "dist/main.js"]
