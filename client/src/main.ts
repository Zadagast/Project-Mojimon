import "./style.css";
import { Game } from "./game";

window.addEventListener("DOMContentLoaded", () => {
  const loginOverlay = document.getElementById("login-overlay") as HTMLDivElement;
  const loginForm = document.getElementById("login-form") as HTMLFormElement;
  const nicknameInput = document.getElementById("nickname") as HTMLInputElement;
  const connectionStatus = document.getElementById("connection-status") as HTMLDivElement;
  const playerCount = document.getElementById("player-count") as HTMLSpanElement;
  const playersList = document.getElementById("players-list") as HTMLUListElement;

  const genderMaleBtn = document.getElementById("gender-male") as HTMLButtonElement;
  const genderFemaleBtn = document.getElementById("gender-female") as HTMLButtonElement;
  let selectedGender = "male";

  genderMaleBtn.addEventListener("click", () => {
    selectedGender = "male";
    genderMaleBtn.classList.add("active");
    genderFemaleBtn.classList.remove("active");
  });

  genderFemaleBtn.addEventListener("click", () => {
    selectedGender = "female";
    genderFemaleBtn.classList.add("active");
    genderMaleBtn.classList.remove("active");
  });

  // Initial random nickname suffix
  nicknameInput.value = `Hero_${Math.floor(1000 + Math.random() * 9000)}`;

  loginForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const nickname = nicknameInput.value.trim();
    if (!nickname) return;

    // Fade out overlay
    loginOverlay.style.opacity = "0";
    setTimeout(() => {
      loginOverlay.style.display = "none";
    }, 500);

    // Boot game
    const game = new Game(nickname, selectedGender);
    game.init((status: string, extra?: any) => {
      // Callback to update UI HUD
      if (status === "connecting") {
        connectionStatus.textContent = "Connecting to server...";
        connectionStatus.className = "status-connecting";
      } else if (status === "connected") {
        connectionStatus.textContent = "Connected";
        connectionStatus.className = "status-connected";
      } else if (status === "disconnected") {
        connectionStatus.textContent = "Disconnected from server";
        connectionStatus.className = "status-connecting";
      } else if (status === "players_update") {
        const players = extra as { id: string; name: string; isMe: boolean }[];
        playerCount.textContent = players.length.toString();
        
        // Redraw player list
        playersList.innerHTML = "";
        players.forEach(p => {
          const li = document.createElement("li");
          
          const dot = document.createElement("div");
          dot.className = `player-dot ${p.isMe ? "" : "other"}`;
          
          const nameSpan = document.createElement("span");
          nameSpan.className = `player-name ${p.isMe ? "me" : ""}`;
          nameSpan.textContent = p.name + (p.isMe ? " (You)" : "");
          
          li.appendChild(dot);
          li.appendChild(nameSpan);
          playersList.appendChild(li);
        });
      }
    });
  });
});
