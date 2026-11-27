pipeline {
    agent any

    stages {

        stage('Restore') {
            steps {
                bat 'dotnet restore GRR.csproj'
            }
        }

        stage('Build') {
            steps {
                bat 'dotnet build GRR.csproj --configuration Release --no-restore'
            }
        }

        stage('Test') {
            steps {
                bat 'dotnet test GRR.csproj --configuration Release --no-build'
            }
        }

        stage('Publish') {
            steps {
                bat 'if exist publish rmdir /s /q publish'
                bat 'dotnet publish GRR.csproj --configuration Release --output publish'
            }
        }
    }
}
