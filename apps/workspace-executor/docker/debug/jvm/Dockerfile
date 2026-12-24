FROM node:24.23.0-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends openjdk-21-jdk-headless maven && rm -rf /var/lib/apt/lists/*
RUN mvn -B -q org.apache.maven.plugins:maven-dependency-plugin:3.8.1:get -Dartifact=com.microsoft.java:com.microsoft.java.debug.core:0.53.1

RUN mkdir /opt/java && find /root/.m2 -regextype posix-extended -regex '.*/(commons-lang3-3.17.0|commons-io-2.16.1|reactive-streams-1.0.4|rxjava-2.2.21|gson-2.8.9|com.microsoft.java.debug.core-0.53.1).jar' -exec cp {} /opt/java/ \; && rm -rf /root/.m2
COPY Server.java /opt/java/
RUN javac -cp '/opt/java/*' /opt/java/Server.java
USER node
