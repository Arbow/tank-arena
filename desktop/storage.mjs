import fs from 'node:fs/promises';
import path from 'node:path';

export async function prepareData(appDir, userDir) {
  const botsDir = path.join(userDir, 'bots');
  const reportsDir = path.join(userDir, 'reports');
  await fs.mkdir(botsDir, { recursive: true });
  await fs.mkdir(reportsDir, { recursive: true });
  // Seed missing strategies without overwriting local edits on upgrade.
  const source = path.join(appDir, 'bots');
  for (const file of await fs.readdir(source)) {
    if (!file.endsWith('.js')) continue;
    const bytes = await fs.readFile(path.join(source, file));
    try {
      await fs.writeFile(path.join(botsDir, file), bytes, { flag: 'wx' });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  return { botsDir, reportsDir };
}
