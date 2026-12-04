FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY --from=build /app/dist ./dist
COPY --from=build /app/panel/dist ./panel/dist
# El servicio central aplica el esquema (idempotente) al arrancar: actualiza bases creadas con Release 1.
COPY infra/db/init.sql ./infra/db/init.sql
EXPOSE 3000
