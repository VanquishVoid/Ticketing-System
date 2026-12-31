FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3210 DATA_DIR=/data
RUN mkdir /data && chown node:node /data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.js storage.js mysql.js app.js campus.js campus.png index.html style.css ./
USER node
EXPOSE 3210
CMD ["node","server.js"]
