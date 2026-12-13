import 'dotenv/config';
import process from 'node:process';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.env.DATABASE_URL;
if (!url?.startsWith('file:')) process.exit(0);

const schemaDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../prisma');
const relativeDatabasePath = decodeURIComponent(url.slice('file:'.length).split('?')[0]);
const databasePath = path.resolve(schemaDirectory, relativeDatabasePath);
await mkdir(path.dirname(databasePath), { recursive: true });
try {
  const handle = await open(databasePath, 'wx');
  await handle.close();
} catch (error) {
  if (error?.code !== 'EEXIST') throw error;
}
