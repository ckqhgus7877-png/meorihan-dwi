FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY app.json App.js AllCards.js CustomerCalendar.js SalesScreen.js theme.js ./
COPY assets/brand-symbol.png ./assets/
RUN EXPO_PUBLIC_API_URL=/ CI=1 node node_modules/expo/bin/cli export --platform web --max-workers 2

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server.mjs sales.mjs ./
COPY assets/brand-symbol.svg ./assets/
ENV NODE_ENV=production MHD_HOST=0.0.0.0 MHD_WEB_DIR=/app/dist
CMD ["node", "server.mjs"]
