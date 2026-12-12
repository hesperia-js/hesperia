#!/usr/bin/env bash
# The runner's Microsoft feed is unrelated to Ubuntu's browser and editor dependencies.
source_file=/etc/apt/sources.list.d/microsoft-prod.list
disabled_file=$source_file.hesperia-playwright.disabled
vendor_entry='deb [arch=amd64,arm64,armhf signed-by=/usr/share/keyrings/microsoft-prod.gpg] https://packages.microsoft.com/ubuntu/24.04/prod noble main'

runner_has_microsoft_feed() {
  [[ ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || return 1

  if [[ -e $disabled_file || -L $disabled_file ]]; then
    echo "A previous dependency setup left the Microsoft apt source at $disabled_file" >&2
    exit 1
  fi

  [[ -f $source_file && ! -L $source_file ]] &&
    cmp -s -- "$source_file" <(printf '%s\n' "$vendor_entry")
}

# Keep the restoration trap in the subshell that runs the dependency install.
without_runner_microsoft_feed() (
  restore_source() {
    if [[ -e $disabled_file ]]; then
      sudo -n mv -T -n -- "$disabled_file" "$source_file"

      if [[ -e $disabled_file ]]; then
        echo "Could not restore Microsoft apt source from $disabled_file" >&2
        exit 1
      fi
    fi

    if ! runner_has_microsoft_feed; then
      echo "The runner Microsoft apt source could not be verified after setup" >&2
      exit 1
    fi
    echo 'Verified the restored Microsoft Noble production feed'
  }

  trap restore_source EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  sudo -n mv -T -n -- "$source_file" "$disabled_file"
  [[ ! -e $source_file && ! -L $source_file ]]
  echo 'Installing Ubuntu dependencies without the runner Microsoft Noble production feed'
  "$@"
)
