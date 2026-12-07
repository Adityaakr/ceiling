FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
COPY agent/package.json ./agent/package.json
RUN npm ci

COPY tsconfig.json ./
COPY chips ./chips
COPY prover ./prover
COPY agent ./agent
COPY deployments ./deployments
COPY api/gateway ./api/gateway

ENV CEILING_GATEWAY_HOST=0.0.0.0
ENV CEILING_GATEWAY_MODE=sandbox
ENV PORT=8788
EXPOSE 8788

CMD ["npm", "run", "gateway"]
