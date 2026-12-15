# TradeLab – Virtual Trading & Learning Platform

TradeLab is a paper-trading platform designed to help users learn and practice stock trading without risking real money. It provides a simulated stock market where users can place trades, manage portfolios, track performance, and understand trading strategies.

## Features

- **Virtual Trading:** Start with ₹10,00,000 in virtual capital and practice buying and selling stocks.
- **Market Dashboard:** View simulated stock prices, charts, and market trends.
- **Portfolio Management:** Track holdings, investments, and profit or loss.
- **Watchlists:** Create and manage personalized stock watchlists.
- **Trading Journal:** Record and review trading decisions and executions.
- **Strategy Lab:** Test trading strategies using historical simulated data.
- **Risk Analysis:** Explore different market scenarios and understand potential risks.
- **AI Trading Mentor:** Get AI-powered explanations, trade reviews, and insights into trading patterns.

## Tech Stack

**Frontend:** React, TypeScript, Vite, Tailwind CSS

**Backend:** Node.js, Express.js

**Database:** MongoDB

**AI Integration:** Anthropic API

**Tools:** Docker, GitHub Actions

## Getting Started

### Prerequisites
- Node.js 20 or above
- Docker Desktop
- Git

### Installation

1. Clone the repository:

```bash
git clone <repository-url>
cd tradelab
```

2. Create an environment file:

```bash
cp .env.example .env
```

3. Add a secure JWT secret to the `.env` file. Add your Anthropic API key if you want to enable AI features.

4. Start the application:

```bash
docker compose up --build
```

5. Open the application in your browser:

```text
http://localhost:4000
```

## Important Note

TradeLab is strictly an educational simulation platform. It does not involve real money or execute actual stock market transactions. All stock prices and market data are simulated.

## Future Scope

- Personalized learning paths and interactive trading lessons.
- Additional trading strategies and analytical tools.
- More advanced AI-powered learning features.

---

**TradeLab – Learn, Practice, and Understand Trading Without Financial Risk.**
