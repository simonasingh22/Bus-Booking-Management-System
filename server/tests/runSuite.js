const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { Worker } = require('node:worker_threads');

const testFiles = readdirSync(__dirname)
  .filter((file) => file.endsWith('.test.js'))
  .sort();

const runFile = (file) => new Promise((resolve, reject) => {
  const worker = new Worker(join(__dirname, file), { stdout: true, stderr: true });
  worker.stdout.pipe(process.stdout);
  worker.stderr.pipe(process.stderr);
  worker.once('error', reject);
  worker.once('exit', (code) => {
    if (code === 0) resolve();
    else reject(new Error(`${file} exited with code ${code}`));
  });
});

const runSuite = async () => {
  let failedFiles = 0;

  for (const file of testFiles) {
    try {
      await runFile(file);
    } catch (error) {
      failedFiles += 1;
      console.error(`Test file failed: ${error.message}`);
    }
  }

  console.log(`Backend suite: ${testFiles.length} files, ${failedFiles} failed.`);
  if (failedFiles > 0) process.exitCode = 1;
};

runSuite().catch((error) => {
  console.error(`Unable to run backend tests: ${error.message}`);
  process.exitCode = 1;
});
