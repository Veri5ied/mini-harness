# The playground, ready to share behind an access code (decision 0024).
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# tsx runs the TypeScript directly, so dev dependencies are kept.
RUN npm ci --include=dev && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src
# Reminders, lists and memory live here: mount a volume on /data so they survive restarts.
ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/data/kid.db PROVIDER=openrouter
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["npx", "tsx", "src/playground.ts"]
