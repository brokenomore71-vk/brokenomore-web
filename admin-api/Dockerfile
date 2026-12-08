# admin-api/Dockerfile — built by Cloud Build via `bash admin-api/deploy.sh deploy`.
FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src

USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
