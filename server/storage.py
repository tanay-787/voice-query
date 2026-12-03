from datetime import UTC, datetime, timedelta

from azure.storage.blob import (
    BlobSasPermissions,
    BlobServiceClient,
    ContentSettings,
    generate_blob_sas,
)

from config import AZURE_STORAGE_CONNECTION_STRING, AZURE_STORAGE_CONTAINER

_blob_service_client = None


def get_blob_service_client():
    global _blob_service_client
    if _blob_service_client is None:
        if not AZURE_STORAGE_CONNECTION_STRING:
            raise ValueError("AZURE_STORAGE_CONNECTION_STRING is not configured.")
        _blob_service_client = BlobServiceClient.from_connection_string(
            AZURE_STORAGE_CONNECTION_STRING
        )
    return _blob_service_client


def get_container_client():
    client = get_blob_service_client()
    return client.get_container_client(AZURE_STORAGE_CONTAINER)


def resolve_blob_name(identifier: str) -> str:
    return identifier if identifier.endswith(".pdf") else f"{identifier}.pdf"


def upload_document_blob(identifier: str, file_bytes: bytes, filename: str) -> str:
    """
    Uploads document file bytes to Azure Blob Storage container 'documents'.
    If the blob already exists (e.g. content-addressed hash), re-upload is skipped.
    Returns the public blob URL.
    """
    container = get_container_client()
    blob_name = resolve_blob_name(identifier)
    blob_client = container.get_blob_client(blob_name)

    if not blob_client.exists():
        blob_client.upload_blob(
            file_bytes,
            overwrite=True,
            content_settings=ContentSettings(
                content_type="application/pdf", content_disposition=f'inline; filename="{filename}"'
            ),
        )
    return blob_client.url


def download_document_blob(identifier: str) -> bytes:
    """
    Downloads raw document bytes from Azure Blob Storage.
    """
    container = get_container_client()
    blob_name = resolve_blob_name(identifier)
    blob_client = container.get_blob_client(blob_name)
    return blob_client.download_blob().readall()


def delete_document_blob(identifier: str) -> bool:
    """
    Deletes the document blob from Azure Blob Storage.
    """
    try:
        container = get_container_client()
        blob_name = resolve_blob_name(identifier)
        blob_client = container.get_blob_client(blob_name)
        if blob_client.exists():
            blob_client.delete_blob()
            return True
        return False
    except Exception as e:
        print(f"[Azure Blob] Failed to delete blob {identifier}: {e}")
        return False


def generate_sas_url(identifier: str, expiry_hours: int = 24) -> str:
    """
    Generates a secure temporary SAS URL for direct client reading/downloading.
    """
    container = get_container_client()
    blob_name = resolve_blob_name(identifier)
    blob_client = container.get_blob_client(blob_name)

    client = get_blob_service_client()
    account_name = client.account_name or ""
    sas_token = generate_blob_sas(
        account_name=account_name,
        container_name=AZURE_STORAGE_CONTAINER,
        blob_name=blob_name,
        account_key=client.credential.account_key,
        permission=BlobSasPermissions(read=True),
        expiry=datetime.now(UTC) + timedelta(hours=expiry_hours),
    )

    return f"{blob_client.url}?{sas_token}"


def resolve_briefing_blob_name(identifier: str) -> str:
    clean_id = identifier.replace(".pdf", "").strip()
    return f"briefings/{clean_id}.wav"


def upload_briefing_blob(identifier: str, audio_bytes: bytes) -> str:
    """
    Uploads synthesized Jenny briefing WAV audio to Azure Blob Storage under briefings/.
    Returns the public blob URL.
    """
    container = get_container_client()
    blob_name = resolve_briefing_blob_name(identifier)
    blob_client = container.get_blob_client(blob_name)

    blob_client.upload_blob(
        audio_bytes,
        overwrite=True,
        content_settings=ContentSettings(
            content_type="audio/wav",
            content_disposition=f'inline; filename="{blob_name.split("/")[-1]}"',
        ),
    )
    return blob_client.url


def generate_briefing_sas_url(identifier: str, expiry_hours: int = 24) -> str:
    """
    Generates a secure temporary SAS URL for direct briefing audio playback.
    """
    container = get_container_client()
    blob_name = resolve_briefing_blob_name(identifier)
    blob_client = container.get_blob_client(blob_name)

    client = get_blob_service_client()
    account_name = client.account_name or ""
    sas_token = generate_blob_sas(
        account_name=account_name,
        container_name=AZURE_STORAGE_CONTAINER,
        blob_name=blob_name,
        account_key=client.credential.account_key,
        permission=BlobSasPermissions(read=True),
        expiry=datetime.now(UTC) + timedelta(hours=expiry_hours),
    )

    return f"{blob_client.url}?{sas_token}"


def delete_briefing_blob(identifier: str) -> bool:
    """
    Deletes the briefing audio blob from Azure Blob Storage.
    """
    try:
        container = get_container_client()
        blob_name = resolve_briefing_blob_name(identifier)
        blob_client = container.get_blob_client(blob_name)
        if blob_client.exists():
            blob_client.delete_blob()
            return True
        return False
    except Exception as e:
        print(f"[Azure Blob] Failed to delete briefing blob {identifier}: {e}")
        return False


def briefing_blob_exists(identifier: str) -> bool:
    """
    Checks if a synthesized briefing audio WAV blob exists on Azure Blob Storage.
    """
    try:
        container = get_container_client()
        blob_name = resolve_briefing_blob_name(identifier)
        blob_client = container.get_blob_client(blob_name)
        return blob_client.exists()
    except Exception as e:
        print(f"[Azure Blob] Failed to check briefing blob existence {identifier}: {e}")
        return False


def copy_briefing_blob(source_identifier: str, target_identifier: str) -> bool:
    """
    Copies an existing briefing audio blob server-side inside Azure Blob Storage
    without downloading bytes or re-synthesizing via Azure Speech TTS.
    Returns True if copied cleanly, False if missing/failed so caller can fall back.
    """
    try:
        source_sas_url = generate_briefing_sas_url(source_identifier, expiry_hours=1)
        container = get_container_client()
        target_blob = container.get_blob_client(resolve_briefing_blob_name(target_identifier))
        copy_props = target_blob.start_copy_from_url(source_sas_url)
        return copy_props.get("copy_status") == "success"
    except Exception as e:
        print(
            f"[Azure Blob] Server-side briefing copy failed ({source_identifier} -> {target_identifier}): {e}"
        )
        return False
