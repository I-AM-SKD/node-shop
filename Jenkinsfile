pipeline {
  agent any
  tools { nodejs 'node22' }
  triggers { pollSCM('H/5 * * * *') }

  stages {
    stage('Install') {
      steps { sh 'npm ci' }
    }
    stage('Test') {
      steps { sh 'npm test' }
    }
    stage('Deploy') {
      steps {
        withCredentials([sshUserPrivateKey(
          credentialsId: 'node-shop-deploy',
          keyFileVariable: 'KEY',
          usernameVariable: 'SSH_USER'
        )]) {
          sh '''
            tar -czf app.tgz src package.json package-lock.json ecosystem.config.js
            ssh -i "$KEY" -o StrictHostKeyChecking=accept-new "$SSH_USER@$DEPLOY_HOST" '
              set -e
              cd ~/node-shop
              rm -rf src
              tar -xzf -
              npm ci --omit=dev
              pm2 startOrReload ecosystem.config.js --update-env
              pm2 save
              sleep 2
              curl -fsS localhost:3000/health
            ' < app.tgz
          '''
        }
      }
    }
  }
}