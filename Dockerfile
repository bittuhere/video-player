# Drive Cinema API + static frontend server.
# Build:  docker build -t drive-cinema .
# Run:    docker run --rm -p 8787:8787 -e API_GDRIVE=<your-key> drive-cinema
FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps

COPY . .
RUN npm run assets && npm run build

ENV HOST=0.0.0.0
ENV PORT=8787
EXPOSE 8787

CMD ["npm", "start"]
