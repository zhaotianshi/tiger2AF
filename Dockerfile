FROM node:22-alpine AS builder

WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine

WORKDIR /app
RUN apk add --no-cache libstdc++ && addgroup -g 1001 -S app && adduser -S -u 1001 -G app app \
  && mkdir -p /app/data && chown app:app /app/data
COPY --from=builder /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public

USER app
ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/app/data/2fa.db

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q --tries=1 --spider http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/server.js"]
