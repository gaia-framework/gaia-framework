FROM node:24.23.0-trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends maven openjdk-21-jdk-headless \
    && rm -rf /var/lib/apt/lists/* \
    && mvn -B -q org.apache.maven.plugins:maven-dependency-plugin:3.8.1:get \
        -Dartifact=com.microsoft.java:com.microsoft.java.debug.core:0.53.1 \
    && mkdir /opt/java \
    && find /root/.m2 -type f \( \
        -name 'commons-lang3-3.17.0.jar' -o -name 'commons-io-2.16.1.jar' \
        -o -name 'reactive-streams-1.0.4.jar' -o -name 'rxjava-2.2.21.jar' \
        -o -name 'gson-2.8.9.jar' -o -name 'com.microsoft.java.debug.core-0.53.1.jar' \
    \) -exec cp {} /opt/java/ \; \
    && rm -rf /root/.m2
COPY Server.java /opt/java/
RUN javac -cp '/opt/java/*' /opt/java/Server.java
USER node
