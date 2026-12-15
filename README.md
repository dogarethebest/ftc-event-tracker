FTC Team Match Time Finder

A web application that makes it easy to find, view, and share competition schedules for a specific FIRST Tech Challenge (FTC) team.

The project consists of:

* Backend: Communicates with the official FIRST Tech Challenge API to retrieve team and event information.
* Frontend: Displays upcoming competitions, match schedules, livestream links, and other event information in an easy-to-use interface.
* Shareable URLs: Allows users to share a team’s event information and page configuration with others.

Features

* Look up competition events by FTC team number.
* Automatically identify the closest upcoming competition.
* Display qualification and playoff match schedules.
* Show alliance partners and opposing teams.
* Display available event livestream links.
* Share event information through a URL.
* Save personal match notes locally in the browser.

Requirements

Before getting started, make sure you have:

* Node.js installed.
* npm (included with Node.js).
* An official FIRST Tech Challenge API key.

Installation and Setup

1. Obtain a FIRST API Key

You will need an API key to communicate with the official FTC API.

1. Visit the FIRST Tech Challenge API Services.
2. Follow the instructions to obtain your API credentials.
3. Convert your API key into the required authorization token.

For additional information, see the FIRST API Authorization Documentation.

2. Configure Environment Variables

Copy the example environment configuration:

cp .env.dist .env

Open .env and enter your FIRST API credentials and other required configuration values.

3. Install Dependencies

From the project’s root directory, run:

npm install

4. Start the Application

Once the dependencies are installed and your configuration is complete, start the server:

npm start

The application should now be running on the configured port.

Cloudflare Turnstile (Optional)

Cloudflare Turnstile can be configured to provide an additional layer of protection for backend API requests.

1. Create a Turnstile Site

1. Visit the Cloudflare Dashboard.
2. Navigate to Turnstile.
3. Create a new site.
4. Copy the generated Site Key and Secret Key.

2. Configure Turnstile

Add your Turnstile configuration to the .env file:

cloudflare:
  Turnstile:
    enabled: true
    siteKey: "YOUR_SITE_KEY"
    secretKey: "YOUR_SECRET_KEY"
    sessionSecret: "YOUR_SESSION_SECRET"

Replace the placeholder values with your actual credentials.

3. Generate a Session Secret

Generate a cryptographically secure session secret using:

openssl rand -hex 32

Copy the generated output into the sessionSecret field in your .env file.

Important: Keep your Site Secret, API credentials, and Session Secret private. Never commit your .env file to a public repository.

Reverse Proxy Recommendation

It is highly recommended to run this application behind a reverse proxy, such as Caddy.

A reverse proxy can provide:

* HTTPS encryption.
* Custom domain support.
* Centralized routing.
* Additional security controls.

Technologies Used

* Node.js
* Express
* JavaScript
* HTML and CSS
* FIRST Tech Challenge API
* Cloudflare Turnstile (optional)

License

See the repository for licensing information.