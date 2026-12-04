# node:18-alpine — minimal image
FROM node:18-alpine

# docker CLI needed for scenario triggers (stop/start containers)
RUN apk add --no-cache docker-cli

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY server.js .
COPY public/ public/

EXPOSE 3000
CMD ["node", "server.js"]
