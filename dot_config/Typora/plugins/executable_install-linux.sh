#!/bin/bash

typora_home=''

# use arguments `-path` or `-p`
while [[ "$#" -gt 0 ]]; do
  case $1 in
  -p | --path)
    typora_home="$2"
    shift
    ;;
  *)
    echo "Unknown parameter passed: $1"
    exit 1
    ;;
  esac
  shift
done

# use Candidates
if [[ ! -e "$typora_home" ]]; then
  paths=(
    # LINUX_START
    "/usr/share/typora"
    "/usr/local/share/typora"
    "/opt/typora"
    "/opt/Typora"
    "$HOME/.local/share/Typora"
    "$HOME/.local/share/typora"
    # LINUX_END

    
  )

  for path in "${paths[@]}"; do [ -d "$path" ] && typora_home="$path" && break; done
fi

if [[ -e "$typora_home" ]]; then
  echo "Typora Home: $typora_home"
else
  echo 'Can not find Typora home directory.'
  exit 1
fi
html_path=''

window_html_path_candidates=(
    # LINUX_START
    "$typora_home/resources/app/window.html"
    "$typora_home/resources/appsrc/window.html"
    "$typora_home/resources/window.html"
    # LINUX_END

    
)

for window_html_path in "${window_html_path_candidates[@]}"; do
  if [[ -e "$window_html_path" ]]; then
    html_path="$window_html_path"
    break
  fi
done

if [[ -e "$html_path" ]]; then
  echo "index.html path: $html_path"
else
  echo 'Can not find `window.html`.'
  exit 1
fi
html=$(cat "$html_path")

# LINUX_START
userdata_url=$(echo "$html" | grep -oP 'typora:/(/app)?/userData' | head -n 1)
userdata_path="$HOME/.config/Typora"
# LINUX_END



echo "UserData path: $userdata_path"

escape_for_sed() {
  echo "$1" | sed -E 's/[]\/$*.^|[]/\\&/g'
}

plugin_script="<script src=\"$userdata_url/plugins/loader.js\" type=\"module\"></script>"

# Compare against the raw tag; the escaped form is only for sed.
if [[ ! "$html" == *"$plugin_script"* ]]; then
  echo "Editing File: $html_path"

  # Insert script
  new_html=$(echo "$html" | sed "s|</body>|$(escape_for_sed "$plugin_script")</body>|")

  # Update html
  echo "$new_html" > "$html_path"
fi

# Copy files (always, so re-running the installer also upgrades an existing install)
plugin_path="$userdata_path/plugins"
script_dir="$(cd "$(dirname "$0")" && pwd)"
if [[ "$script_dir" != "$plugin_path" ]]; then
  echo "Copying plugin files to \"$plugin_path\"..."
  mkdir -p "$plugin_path"
  cp -R "$script_dir/." "$plugin_path"
fi

echo "Successfully installed Typora Community Plugin."
