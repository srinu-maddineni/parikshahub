FROM node:22-bookworm-slim AS build
WORKDIR /portal
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
FROM node:22-bookworm-slim
WORKDIR /portal
COPY --from=build /portal/dist ./dist
COPY server.mjs ./
USER node
CMD ["node","server.mjs"]
