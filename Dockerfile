FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
COPY kiosk/windows ./kiosk/windows
# зворотний проксі (Caddy, nginx) на хості видно з мережі Docker
ENV PORT=3000 DATA_DIR=/data TRUST_PROXY=loopback,172.16.0.0/12 TZ=Europe/Kyiv
VOLUME /data
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
