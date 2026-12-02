# OpenWorld3D 🌐

### Turn natural language into interactive 3D worlds.

**OpenWorld3D** is an MCP-powered 3D world generation engine that lets AI agents create, build and publish interactive, walkable 3D environments from simple text prompts.

Imagine asking your AI:

> "Build me a Japanese village with traditional houses, a river, wooden bridges and mountains."

Your AI plans it. OpenWorld3D builds it. You get a 3D world you can actually walk through and explore.

**One generation engine. Any AI agent. Infinite possibilities.**

## ✨ What makes it interesting?

- 🌍 **World Generation** – Turn natural language descriptions into complete 3D environments.
- 🚶 **Walkable Worlds** – Explore generated environments with first-person controls.
- 🧩 **Intelligent Layouts** – Automatically arrange objects, rooms, buildings and spatial relationships.
- 🛠️ **Procedural Generation** – Combine existing 3D assets with custom-generated geometry.
- 🧪 **Automated Testing** – Validate layouts, collisions, visibility and walkability before publishing.
- 🔗 **Shareable Worlds** – Publish environments as browser-accessible links.

## 🧠 How it works

OpenWorld3D uses the Model Context Protocol (MCP) to expose world-generation capabilities to AI agents.

The AI handles reasoning and planning. OpenWorld3D handles construction, rendering, testing and hosting.

```text
User Prompt
    |
    v
Any AI Agent
    |
    | MCP
    v
OpenWorld3D
    |
    v
World Planning & Asset Discovery
    |
    v
3D World Compiler
    |
    v
Automated Testing
    |
    v
Published Interactive World
    |
    v
   Explore!
```

## 🔌 Built for any AI agent

OpenWorld3D is designed to work independently of any particular LLM or AI provider.

The goal is to make its world-generation tools accessible to any AI agent that supports MCP.

One backend. Multiple agents. One shared world-generation capability.

## ⚙️ Tech Stack

| Layer             | Technology          |
| ----------------- | ------------------- |
| Runtime           | Node.js, TypeScript |
| Agent integration | MCP                 |
| 3D Engine         | Three.js            |
| 3D Assets         | GLB / glTF          |
| Database          | PostgreSQL          |
| Job Queue         | pg-boss             |
| Validation        | Zod                 |
| Testing           | Playwright          |
| Storage           | Cloudflare R2       |

## 🚧 Development Status

OpenWorld3D is actively under development.

Current development focuses on the core MCP server, procedural world generation, spatial layout engine, browser runtime and automated testing pipeline.

The initial milestones cover interior environments, connected buildings, outdoor environments and increasingly complex worlds.

The long-term vision is general-purpose 3D world generation without predefined environment limitations.

## 🗺️ Roadmap

- [x] Architecture and system design
- [x] MCP server and tool integration
- [x] Core world compiler and runtime
- [x] Interior world generation
- [x] Multi-room and building generation
- [x] Outdoor environment generation
- [ ] Complex world generation
- [ ] Broader AI agent integrations

## 🤝 Contributing

Interested in AI agents, MCP, procedural generation, Three.js or 3D environments?

Contributions, ideas and feedback are welcome.

---

**OpenWorld3D** — Give AI agents the ability to build worlds.
