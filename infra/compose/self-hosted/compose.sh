# Source from the framework root for source builds or the copied recipe for local images.
: "${gaia_dir:=$HOME/.gaia/self-hosted}"

dc() (
  if [ -f infra/compose/self-hosted/compose.yaml ]; then
    recipe=infra/compose/self-hosted
  elif [ -f ./compose.yaml ] && [ -f ./init.mts ]; then
    recipe=.
  else
    echo "Run dc from the framework root or the self-hosted Compose directory." >&2
    return 1
  fi

  if [ -e "$gaia_dir/compose.override.yaml" ] || [ -L "$gaia_dir/compose.override.yaml" ]; then
    set -- -f "$gaia_dir/compose.override.yaml" "$@"
  fi
  if [ "$recipe" != . ] && [ -f infra/compose/compose.source.yaml ]; then
    set -- -f infra/compose/compose.source.yaml "$@"
  fi
  docker compose --env-file "$gaia_dir/.env" -f "$recipe/compose.yaml" "$@"
)
