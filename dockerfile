# Use an official, lightweight Node.js LTS image
FROM node:20-alpine

# Set the working directory inside the container
WORKDIR /app

# Copy package.json and package-lock.json first for better caching
COPY package*.json ./

# Install production dependencies cleanly
RUN npm ci --omit=dev

# Copy the rest of your application source code
COPY . .

# Run as a non-root user for security
USER node

# Expose the port your app listens on
EXPOSE 3000

# Start the application directly with node so signals (like SIGTERM) are handled properly
CMD ["node", "server.js"]