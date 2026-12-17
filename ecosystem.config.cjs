module.exports = {
  apps: [
    {
      name: 'duckdb-studio',
      script: 'src/server.js',
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,
      watch: false,
      kill_timeout: 45000,
      env: { NODE_ENV: 'production' },
    },
  ],
};
