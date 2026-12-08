# ~/.config/zsh/modules/zoxide.zsh

if command -v zoxide >/dev/null 2>&1; then
  # Di default zoxide esclude $HOME dal database: vuoto = nessuna esclusione
  export _ZO_EXCLUDE_DIRS=
  _zoxide_init="$(zoxide init zsh --cmd cd 2>/dev/null)"
  _zoxide_init="${_zoxide_init//$'\r'/}"
  [[ -n "$_zoxide_init" ]] && eval "$_zoxide_init"
  # zoxide 0.10.0 (MSYS2): l'init genera cygpath -w "\builtin pwd -L" senza $(); togliere quando corretto upstream
  function __zoxide_pwd() { \command cygpath -w "$(\builtin pwd -L)" }
  unset _zoxide_init
fi
