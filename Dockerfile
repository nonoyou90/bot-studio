# Runs Bot Studio on any container host (Fly.io, Railway, a VPS, Docker locally).
#
#   docker build -t bot-studio .
#   docker run -p 3000:3000 -e ADMIN_PASSWORD=change-me bot-studio
#
# The first start seeds the demo data and starts the server on port 3000.
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app

# Dependencies first, so a code change does not reinstall them.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .
RUN mkdir -p data

EXPOSE 3000
CMD ["bash", "start.sh"]
