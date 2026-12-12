# lockstep-server: the rehearsal API. Node 22 runs the TypeScript directly
# (type stripping), so there is no build step. The web app ships separately.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev -w @lockstep/core -w @lockstep/server --ignore-scripts && npm cache clean --force
COPY core/src core/src
COPY server/src server/src
USER node
ENV HOST=0.0.0.0 PORT=8080
EXPOSE 8080
WORKDIR /app/server
CMD ["node", "src/main.ts"]
