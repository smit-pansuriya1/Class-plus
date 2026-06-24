# Backend — Express API, VideoSDK token/room handling, webhooks, SSE streams.
FROM node:20-alpine

WORKDIR /app

# Install production dependencies first (better layer caching).
COPY package*.json ./
RUN npm ci --omit=dev

# App source.
COPY . .

ENV NODE_ENV=production
ENV PORT=8000
EXPOSE 8000

# Provide secrets at runtime, e.g.:
#   docker run -p 8000:8000 \
#     -e VIDEOSDK_API_KEY=... -e VIDEOSDK_SECRET=... \
#     -e WEBHOOK_URL=https://your-domain/webhook \
#     -e FRONTEND_ORIGIN=http://localhost:3000 \
#     class-pluss-backend
CMD ["node", "server.js"]
