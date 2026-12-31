FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3210 DATA_DIR=/data
RUN mkdir /data && chown node:node /data
COPY server.js app.js campus.js campus.png index.html style.css package.json ./
USER node
EXPOSE 3210
CMD ["node","server.js"]
