import fs from 'fs';
import path from 'path';

const rootDir = process.cwd();
const publicDir = path.join(rootDir, 'public');
const distPublicDir = path.join(rootDir, 'dist', 'public');

fs.mkdirSync(distPublicDir, { recursive: true });

for (const fileName of ['index.html', 'im.html', 'tasks.html', 'styles.css']) {
  fs.copyFileSync(path.join(publicDir, fileName), path.join(distPublicDir, fileName));
}
