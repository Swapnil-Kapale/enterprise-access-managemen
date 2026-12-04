# node:18-alpine — minimal image, no dev tools, small footprint
FROM node:18-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY server.js grpc-server.js employee.proto ./

EXPOSE 3003 50051

CMD ["sh", "-c", "node grpc-server.js & node server.js"]
