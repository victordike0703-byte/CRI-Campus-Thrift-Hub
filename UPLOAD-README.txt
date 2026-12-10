CRI Campus Thrift Hub — latest upload package

Upload/replace these files in the existing GitHub repository, preserving the folder structure.

Included:
- server.js
- package.json
- the complete public/ folder
- SUPABASE_MIGRATION_V2.sql
- SUPABASE_NOTIFICATIONS_MIGRATION.sql
- deployment and go-live guides

Never upload .env, service-role keys, database exports, upgrade-backup folders, or live user uploads.
After committing, confirm the existing Render service deploys the repository and keep these environment variables in Render:
SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, ADMIN_EMAIL, ADMIN_PASSWORD, NODE_ENV.
