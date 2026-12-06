# Neon PostgreSQL setup

The accounting API stores its append-only ledger in PostgreSQL. Neon works with the existing `pg` driver; use Neon's **pooled** connection string so serverless requests share managed connections.

## Local development

1. Create a Neon project and database at [console.neon.tech](https://console.neon.tech/).
2. In the Neon connection details, copy the pooled connection string. It should use the `-pooler` hostname and include `sslmode=require`, for example:

   ```text
   postgresql://USER:PASSWORD@ep-example-pooler.us-east-2.aws.neon.tech/DATABASE?sslmode=require
   ```

3. Create `.env.local` in the project root (this file is git-ignored) and add your actual connection string:

   ```dotenv
   DATABASE_URL='postgresql://USER:PASSWORD@ep-example-pooler.REGION.aws.neon.tech/DATABASE?sslmode=require'
   ```

4. Install dependencies, apply the schema, and start the app:

   ```sh
   npm install
   npm run migrate
   npm start
   ```

The migration creates the accounting tables in Neon. Running it again is safe.

## Vercel

In the Vercel project, go to **Settings → Environment Variables** and add `DATABASE_URL` with the Neon pooled connection string. Enable it for the environments you use (Production and/or Preview), then redeploy. Vercel injects the variable into the accounting API; do not commit `.env.local` or put credentials in source code.

> Neon persistence currently applies to the `/api/accounting` ledger. The other prototype APIs still use local JSON-file storage and are not made durable by setting `DATABASE_URL`.
