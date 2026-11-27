pipeline {
    agent any

    stages {

        stage('Checkout') {
            steps {
                checkout scm
            }
        }

        stage('Restore') {
            steps {
                bat 'dotnet restore Dixon.CommandCenter.API/Dixon.CommandCenter.API.csproj'
            }
        }

        stage('Build') {
            steps {
                bat 'dotnet build Dixon.CommandCenter.API/Dixon.CommandCenter.API.csproj --configuration Release --no-restore'
            }
        }

        stage('Test') {
            steps {
                bat 'dotnet test --configuration Release --no-build'
            }
        }

        stage('Publish API') {
            steps {
                bat 'dotnet publish Dixon.CommandCenter.API/Dixon.CommandCenter.API.csproj --configuration Release --output publish\\api'
            }
        }

        stage('Prepare Frontend') {
            steps {
                bat 'if exist publish\\frontend rmdir /s /q publish\\frontend'
                bat 'mkdir publish\\frontend'
                bat 'xcopy /E /I /Y frontend\\* publish\\frontend\\'
            }
        }
    }
}