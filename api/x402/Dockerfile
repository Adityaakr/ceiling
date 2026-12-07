FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
COPY agent/package.json ./agent/package.json
RUN npm ci

COPY tsconfig.json ./
COPY api/x402/src ./api/x402/src

ENV CEILING_X402_HOST=0.0.0.0
ENV PORT=8787
EXPOSE 8787

CMD ["npm", "run", "x402"]
