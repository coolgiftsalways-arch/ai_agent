# Starts the Ollama server. Set OLLAMA_MODELS beforehand to keep models on another drive,
# e.g.  $env:OLLAMA_MODELS = "S:\AI\models"
if (-not $env:OLLAMA_MODELS) { Write-Host "OLLAMA_MODELS not set; using Ollama's default model folder." }
& "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe" serve
