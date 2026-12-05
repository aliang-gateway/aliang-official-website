# Stage 1: Install dependencies
FROM node:25-alpine3.22@sha256:d4f742bdaee57b81d8b1a1c78e210e5c3c2b3892b335a30575956819028c804e AS deps
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

# Stage 2: Build the application
FROM node:25-alpine3.22@sha256:d4f742bdaee57b81d8b1a1c78e210e5c3c2b3892b335a30575956819028c804e AS builder
WORKDIR /app

ARG CDN_URL=""
ARG STRIPE_CURRENCY=cny
ARG PS_WS_BASE=""
ENV NEXT_PUBLIC_CDN_URL=$CDN_URL
ENV NEXT_PUBLIC_STRIPE_CURRENCY=$STRIPE_CURRENCY
# 远程协助操作页的 PS 公开 WS 基址(浏览器直连;空=回落 session-token 返回值)
ENV NEXT_PUBLIC_PS_WS_BASE=$PS_WS_BASE

COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN npm run build

# Stage 3: Production image
FROM node:25-alpine3.22@sha256:d4f742bdaee57b81d8b1a1c78e210e5c3c2b3892b335a30575956819028c804e AS runner
WORKDIR /app

ENV NODE_ENV=production

# Runtime server code resolves API base URL from (in order):
# 1. API_BASE_URL / NEXT_PUBLIC_API_BASE_URL env
# 2. FRONTEND_CONFIG_PATH or ./config.json / ./config.yaml
ARG API_BASE_URL="http://aliang-website-backend:8081"
ENV API_BASE_URL=$API_BASE_URL
ENV NEXT_PUBLIC_API_BASE_URL=$API_BASE_URL

RUN addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nextjs

# 安装 coscli 用于上传静态资源到腾讯云 COS
RUN wget -O /usr/local/bin/coscli https://cosbrowser.cloud.tencent.com/software/coscli/coscli-linux-amd64 \
    && chmod +x /usr/local/bin/coscli

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY scripts/upload-to-cdn.sh /app/scripts/upload-to-cdn.sh

USER nextjs

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "server.js"]
