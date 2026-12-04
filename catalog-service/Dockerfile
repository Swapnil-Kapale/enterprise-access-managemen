# node:18-alpine — minimal image, no dev tools, small footprint
FROM node:18-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY server.js .

EXPOSE 3001
CMD ["node", "server.js"]
