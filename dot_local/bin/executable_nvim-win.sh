#!/usr/bin/env bash
# Lancia il Neovim NATIVO Windows ripulendo le var d'ambiente MSYS
# (HOME/XDG/SHELL) cosi' che usi la sua config Windows (~/AppData/Local/nvim)
# invece di ereditare quella di MSYS2. Path assoluto = niente ricorsione.
# Fonte unica condivisa da: funzione zsh `nvim` e opener "nvim" di yazi.
nvim_win="/c/Appl/Neovim/bin/nvim.exe"

# Antepone git-for-windows al PATH: senza, nvim userebbe il git MSYS, che
# restituisce path in formato MSYS (/d/AI/...) -> nvim li legge come \d\AI\...
# e l'fs watcher fallisce con ENOENT (nvim-tree, gitsigns, fugitive).
git_win="/c/Appl/cmder/vendor/git-for-windows/cmd"

# :connect ssh:// usa l'ssh MSYS2 con BatchMode=yes: la chiave con passphrase
# deve gia' stare in un agent. L'ssh MSYS2 non raggiunge l'agent di WezTerm
# (SSH_AUTH_SOCK ereditato), quindi passa l'agent MSYS2 se il socket esiste.
agent_sock="$HOME/.ssh/agent.sock"
[[ -S $agent_sock ]] && export SSH_AUTH_SOCK="$agent_sock"

exec env \
  -u XDG_CONFIG_HOME \
  -u XDG_DATA_HOME \
  -u XDG_STATE_HOME \
  -u XDG_CACHE_HOME \
  -u XDG_RUNTIME_DIR \
  -u XDG_CONFIG_DIRS \
  -u XDG_DATA_DIRS \
  -u HOME \
  -u SHELL \
  -u PWD \
  -u OLDPWD \
  "PATH=$git_win:$PATH" \
  "$nvim_win" "$@"
