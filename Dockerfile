FROM docker.io/oven/bun:1
# The base image lags behind Debian security updates; vulnscan flags the gap.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN bun install --production
COPY src/ src/
COPY public/ public/
COPY tsconfig.json .

USER bun
EXPOSE 3005
CMD ["bun", "run", "src/index.ts"]
