module.exports = {
    apps: [
        {
            name: 'node-shop',
            script: 'src/server.js',
            env: {NODE_ENV: 'production', PORT:3000}
        }
    ]
}