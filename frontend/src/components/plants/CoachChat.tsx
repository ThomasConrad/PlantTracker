import {
  Component,
  createSignal,
  createEffect,
  For,
  Show,
  onMount,
  onCleanup,
} from "solid-js";
import {
  coachApi,
  CoachMessage,
  CoachSuggestion,
  InputRequest,
} from "@/api/coach";
import { apiClient } from "@/api/client";
import { Button } from "@/components/ui/Button";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { CoachInputWidget } from "@/components/plants/CoachInputWidget";
import { compressImage } from "@/utils/imageCompress";
import type { Photo } from "@/types/api";

interface CoachChatProps {
  plantId: string;
  plantName: string;
}

export const CoachChat: Component<CoachChatProps> = (props) => {
  const [messages, setMessages] = createSignal<CoachMessage[]>([]);
  const [input, setInput] = createSignal("");
  const [pendingImage, setPendingImage] = createSignal<string | undefined>();
  const [loading, setLoading] = createSignal(true);
  const [sending, setSending] = createSignal(false);
  const [streamingText, setStreamingText] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [showGallery, setShowGallery] = createSignal(false);
  const [galleryPhotos, setGalleryPhotos] = createSignal<Photo[]>([]);
  const [galleryLoading, setGalleryLoading] = createSignal(false);
  const [inputAnswers, setInputAnswers] = createSignal<
    Record<string, Record<string, string>>
  >({});
  const [submittedInputMessages, setSubmittedInputMessages] = createSignal<
    Set<string>
  >(new Set());
  const [editingMessageId, setEditingMessageId] = createSignal<string | null>(
    null,
  );
  const [editText, setEditText] = createSignal("");

  let messagesEndRef: HTMLDivElement | undefined;
  let fileInputRef: HTMLInputElement | undefined;
  let editInputRef: HTMLTextAreaElement | undefined;
  let streamAbort: AbortController | undefined;

  const scrollToBottom = () => {
    messagesEndRef?.scrollIntoView({ behavior: "smooth" });
  };

  onMount(async () => {
    try {
      const response = await coachApi.getMessages(props.plantId);
      setMessages(response.messages);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load messages");
    } finally {
      setLoading(false);
    }
  });

  createEffect(() => {
    if (messages().length > 0) {
      scrollToBottom();
    }
  });

  onCleanup(() => {
    streamAbort?.abort();
  });

  const handleSend = async () => {
    const content = input().trim();
    const imageUrl = pendingImage();
    if (!content && !imageUrl) return;

    setInput("");
    setPendingImage(undefined);
    setSending(true);
    setStreamingText("");
    setError(null);

    // Optimistic user message
    const tempMsg: CoachMessage = {
      id: `temp-${Date.now()}`,
      role: "user",
      content,
      imageUrl,
      suggestions: [],
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempMsg]);

    streamAbort = coachApi.streamMessage(
      props.plantId,
      content,
      imageUrl,
      {
        onToken: (text) => {
          setStreamingText((prev) => prev + text);
        },
        onDone: (message) => {
          setStreamingText("");
          setSending(false);
          setMessages((prev) => [
            ...prev.filter((m) => m.id !== tempMsg.id),
            { ...tempMsg, id: `user-${message.id}` },
            message,
          ]);
          streamAbort = undefined;
        },
        onError: (errorMsg) => {
          setStreamingText("");
          setSending(false);
          setError(errorMsg);
          // Remove optimistic message on error
          setMessages((prev) => prev.filter((m) => m.id !== tempMsg.id));
          streamAbort = undefined;
        },
      },
    );
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleFileSelect = async (e: Event) => {
    const target = e.target as HTMLInputElement;
    const file = target.files?.[0];
    if (!file) return;

    try {
      const dataUrl = await compressImage(file, {
        maxDimension: 1024,
        quality: 0.8,
      });
      setPendingImage(dataUrl);
    } catch {
      // Fallback: read uncompressed if compression fails
      const reader = new FileReader();
      reader.onload = () => setPendingImage(reader.result as string);
      reader.readAsDataURL(file);
    }
    target.value = "";
  };

  const openGallery = async () => {
    setShowGallery(true);
    if (galleryPhotos().length === 0) {
      setGalleryLoading(true);
      try {
        const response = await apiClient.getPlantPhotos(props.plantId, {
          limit: 50,
        });
        setGalleryPhotos(response.photos);
      } catch {
        // silently fail — user can still use camera
      } finally {
        setGalleryLoading(false);
      }
    }
  };

  const selectGalleryPhoto = async (photo: Photo) => {
    setShowGallery(false);
    const photoUrl = apiClient.getPhotoUrl(props.plantId, photo.id);
    // Fetch the photo and convert to data URL for the coach API
    try {
      const response = await fetch(photoUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch photo: ${response.status}`);
      }
      const blob = await response.blob();
      // Compress it like a new upload
      const file = new File([blob], photo.originalFilename, {
        type: photo.contentType,
      });
      const dataUrl = await compressImage(file, {
        maxDimension: 1024,
        quality: 0.8,
      });
      setPendingImage(dataUrl);
    } catch {
      // Fallback: use the authenticated plant-scoped image URL directly.
      setPendingImage(photoUrl);
    }
  };

  const handleAcceptSuggestion = async (suggestion: CoachSuggestion) => {
    try {
      const updated = await coachApi.acceptSuggestion(suggestion.id);
      setMessages((prev) =>
        prev.map((m) => ({
          ...m,
          suggestions: m.suggestions.map((s) =>
            s.id === suggestion.id ? updated : s,
          ),
        })),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to accept suggestion");
    }
  };

  const handleDismissSuggestion = async (suggestion: CoachSuggestion) => {
    try {
      const updated = await coachApi.dismissSuggestion(suggestion.id);
      setMessages((prev) =>
        prev.map((m) => ({
          ...m,
          suggestions: m.suggestions.map((s) =>
            s.id === suggestion.id ? updated : s,
          ),
        })),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to dismiss suggestion");
    }
  };

  const suggestionLabel = (type: CoachSuggestion["suggestionType"]) => {
    switch (type) {
      case "schedule_change":
        return "Schedule Change";
      case "new_task":
        return "New Task";
      case "care_action":
        return "Care Action";
      case "photo_request":
        return "Photo Request";
      case "species_correction":
        return "Species ID";
      case "update_attribute":
        return "Update Info";
    }
  };

  const getInputKey = (request: InputRequest, index: number) =>
    (request.params as { key?: string }).key || `question_${index + 1}`;

  const formatInputAnswer = (value: string) =>
    value.startsWith("data:image/") ? "[photo attached]" : value;

  const isHiddenDiagnosticMessage = (message: CoachMessage) =>
    message.role === "user" &&
    (message.content.startsWith("[Inline diagnostic answer") ||
      message.content.startsWith("[User input:"));

  const handleInputResponse = async (
    message: CoachMessage,
    key: string,
    value: string,
  ) => {
    const nextAnswers = {
      ...(inputAnswers()[message.id] || {}),
      [key]: value,
    };

    setInputAnswers((prev) => ({
      ...prev,
      [message.id]: nextAnswers,
    }));

    const requests = message.inputRequests || [];
    const requiredKeys = requests.map((request, index) =>
      getInputKey(request, index),
    );
    const hasAllAnswers = requiredKeys.every((requiredKey) =>
      Boolean(nextAnswers[requiredKey]),
    );

    if (!hasAllAnswers || submittedInputMessages().has(message.id)) {
      return;
    }

    setSubmittedInputMessages((prev) => {
      const next = new Set(prev);
      next.add(message.id);
      return next;
    });

    const imageUrl = requiredKeys
      .map((requiredKey) => nextAnswers[requiredKey])
      .find((answer) => answer?.startsWith("data:image/"));
    const contextContent = [
      "[Inline diagnostic answers]",
      ...requiredKeys.map(
        (requiredKey) =>
          `${requiredKey} = ${formatInputAnswer(nextAnswers[requiredKey])}`,
      ),
    ].join("\n");
    setSending(true);
    setStreamingText("");
    setError(null);

    streamAbort = coachApi.streamMessage(
      props.plantId,
      contextContent,
      imageUrl,
      {
        onToken: (text) => {
          setStreamingText((prev) => prev + text);
        },
        onDone: (message) => {
          setStreamingText("");
          setSending(false);
          setMessages((prev) => [...prev, message]);
          streamAbort = undefined;
        },
        onError: (errorMsg) => {
          setStreamingText("");
          setSending(false);
          setError(errorMsg);
          setSubmittedInputMessages((prev) => {
            const next = new Set(prev);
            next.delete(message.id);
            return next;
          });
          streamAbort = undefined;
        },
      },
    );
  };

  const startEditing = (message: CoachMessage) => {
    if (sending()) return;
    setEditingMessageId(message.id);
    setEditText(message.content);
    // Focus the edit textarea after render
    setTimeout(() => editInputRef?.focus(), 0);
  };

  const cancelEditing = () => {
    setEditingMessageId(null);
    setEditText("");
  };

  const handleEditSubmit = async () => {
    const messageId = editingMessageId();
    const content = editText().trim();
    if (!messageId || !content) return;

    // Find the original message to check if it had an image
    const originalMsg = messages().find((m) => m.id === messageId);
    const imageUrl = originalMsg?.imageUrl;

    cancelEditing();
    setError(null);

    try {
      // Rewind: delete this message and everything after
      const response = await coachApi.rewindToMessage(props.plantId, messageId);
      setMessages(response.messages);

      // Now send the edited message as a new message
      setSending(true);
      setStreamingText("");

      const tempMsg: CoachMessage = {
        id: `temp-${Date.now()}`,
        role: "user",
        content,
        imageUrl,
        suggestions: [],
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, tempMsg]);

      streamAbort = coachApi.streamMessage(props.plantId, content, imageUrl, {
        onToken: (text) => {
          setStreamingText((prev) => prev + text);
        },
        onDone: (message) => {
          setStreamingText("");
          setSending(false);
          setMessages((prev) => [
            ...prev.filter((m) => m.id !== tempMsg.id),
            { ...tempMsg, id: `user-${message.id}` },
            message,
          ]);
          streamAbort = undefined;
        },
        onError: (errorMsg) => {
          setStreamingText("");
          setSending(false);
          setError(errorMsg);
          setMessages((prev) => prev.filter((m) => m.id !== tempMsg.id));
          streamAbort = undefined;
        },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to edit message");
    }
  };

  const handleEditKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleEditSubmit();
    } else if (e.key === "Escape") {
      cancelEditing();
    }
  };

  return (
    <div class="flex flex-col min-h-0 flex-1 overflow-hidden bg-white">
      {/* Messages area */}
      <div class="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 space-y-3">
        <Show when={loading()}>
          <div class="flex justify-center py-8">
            <LoadingSpinner size="lg" />
          </div>
        </Show>

        <Show when={!loading() && messages().length === 0}>
          <div class="text-center text-gray-400 py-12">
            <p class="text-sm">Ask anything about {props.plantName}</p>
          </div>
        </Show>

        <For each={messages()}>
          {(message) => (
            <Show when={!isHiddenDiagnosticMessage(message)}>
              <div
                class={`flex ${message.role === "user" ? "justify-end" : "justify-start"} min-w-0`}
              >
                {/* Edit mode for user messages */}
                <Show
                  when={
                    message.role === "user" &&
                    editingMessageId() === message.id
                  }
                >
                  <div class="max-w-[85%] w-full flex flex-col gap-1.5">
                    <textarea
                      ref={editInputRef}
                      value={editText()}
                      onInput={(e) => setEditText(e.currentTarget.value)}
                      onKeyDown={handleEditKeyDown}
                      rows={Math.min(
                        6,
                        Math.max(2, editText().split("\n").length),
                      )}
                      class="w-full resize-none rounded-2xl border border-primary-300 bg-primary-50 px-3.5 py-2 text-[13px] text-gray-900 focus:outline-none focus:ring-2 focus:ring-primary-500"
                    />
                    <div class="flex justify-end gap-1.5">
                      <button
                        onClick={cancelEditing}
                        class="px-2.5 py-1 text-[11px] text-gray-500 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleEditSubmit}
                        disabled={!editText().trim()}
                        class="px-2.5 py-1 text-[11px] text-white bg-primary-600 rounded-lg hover:bg-primary-700 disabled:opacity-40 transition-colors"
                      >
                        Send
                      </button>
                    </div>
                  </div>
                </Show>

                {/* Normal message bubble */}
                <Show
                  when={
                    !(
                      message.role === "user" &&
                      editingMessageId() === message.id
                    )
                  }
                >
                  <div
                    class={`max-w-[85%] rounded-2xl px-3.5 py-2 overflow-hidden ${
                      message.role === "user"
                        ? "bg-primary-600 text-white rounded-br-md cursor-pointer active:opacity-80 transition-opacity"
                        : "bg-gray-100 text-gray-900 rounded-bl-md"
                    }`}
                    onClick={() => {
                      if (message.role === "user" && !sending()) {
                        startEditing(message);
                      }
                    }}
                  >
                    <Show when={message.imageUrl}>
                      <img
                        src={message.imageUrl}
                        alt="Attached photo"
                        class="rounded-lg mb-2 max-h-40 w-full object-cover"
                      />
                    </Show>
                    <p class="whitespace-pre-wrap break-words text-[13px] leading-relaxed overflow-wrap-anywhere">
                      {message.content}
                    </p>

                  {/* Suggestions */}
                  <Show when={message.suggestions.length > 0}>
                    <div class="mt-2.5 space-y-1.5">
                      <For each={message.suggestions}>
                        {(suggestion) => (
                          <div class="bg-white rounded-lg p-2.5 border border-gray-200">
                            <div class="flex items-center gap-2 mb-0.5">
                              <span class="text-[10px] font-semibold text-primary-600 uppercase tracking-wide">
                                {suggestionLabel(suggestion.suggestionType)}
                              </span>
                              <Show when={suggestion.status !== "pending"}>
                                <span
                                  class={`text-[10px] px-1.5 py-0.5 rounded ${
                                    suggestion.status === "accepted"
                                      ? "bg-green-100 text-green-700"
                                      : "bg-gray-100 text-gray-500"
                                  }`}
                                >
                                  {suggestion.status}
                                </span>
                              </Show>
                            </div>
                            <Show when={suggestion.description}>
                              <p class="text-xs text-gray-700 mb-1.5">
                                {suggestion.description}
                              </p>
                            </Show>
                            <Show when={suggestion.status === "pending"}>
                              <div class="flex gap-1.5 mt-1.5">
                                <Button
                                  size="sm"
                                  variant="primary"
                                  onClick={() =>
                                    handleAcceptSuggestion(suggestion)
                                  }
                                >
                                  Accept
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    handleDismissSuggestion(suggestion)
                                  }
                                >
                                  Dismiss
                                </Button>
                              </div>
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>

                  {/* Input Requests (interactive widgets) */}
                  <Show when={message.inputRequests && message.inputRequests!.length > 0}>
                    <div class="mt-2.5 space-y-1.5">
                      <For each={message.inputRequests}>
                        {(request, index) => {
                          const key = getInputKey(request, index());
                          const answer = () => inputAnswers()[message.id]?.[key];
                          return (
                            <Show
                              when={!answer()}
                              fallback={
                                <div class="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] text-emerald-700">
                                  Answered
                                </div>
                              }
                            >
                              <CoachInputWidget
                                request={request}
                                onSubmit={(k, v) => handleInputResponse(message, k, v)}
                                disabled={
                                  sending() ||
                                  submittedInputMessages().has(message.id)
                                }
                              />
                            </Show>
                          );
                        }}
                      </For>
                      <Show when={(message.inputRequests || []).length > 1}>
                        {(() => {
                          const requests = message.inputRequests || [];
                          const answeredCount = () =>
                            requests.filter((request, index) =>
                              Boolean(
                                inputAnswers()[message.id]?.[
                                  getInputKey(request, index)
                                ],
                              ),
                            ).length;
                          const submitted = () =>
                            submittedInputMessages().has(message.id);

                          return (
                            <p class="text-[11px] text-gray-400">
                              {submitted()
                                ? "Sent"
                                : `${answeredCount()}/${requests.length} answered`}
                            </p>
                          );
                        })()}
                      </Show>
                    </div>
                  </Show>
                  </div>
                </Show>
              </div>
            </Show>
          )}
        </For>

        {/* Streaming response */}
        <Show when={sending()}>
          <div class="flex justify-start min-w-0">
            <div class="max-w-[85%] bg-gray-100 text-gray-900 rounded-2xl rounded-bl-md px-3.5 py-2 overflow-hidden">
              <Show
                when={streamingText()}
                fallback={
                  <div class="flex gap-1 py-1">
                    <div
                      class="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce"
                      style="animation-delay: 0ms"
                    />
                    <div
                      class="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce"
                      style="animation-delay: 150ms"
                    />
                    <div
                      class="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce"
                      style="animation-delay: 300ms"
                    />
                  </div>
                }
              >
                <p class="whitespace-pre-wrap break-words text-[13px] leading-relaxed overflow-wrap-anywhere">
                  {streamingText()}
                </p>
                <span class="inline-block w-0.5 h-3.5 bg-gray-400 animate-pulse ml-0.5 align-text-bottom" />
              </Show>
            </div>
          </div>
        </Show>

        <div ref={messagesEndRef} />
      </div>

      {/* Error */}
      <Show when={error()}>
        <div class="flex-shrink-0 px-3 py-1.5 bg-red-50 text-red-600 text-xs">
          {error()}
        </div>
      </Show>

      {/* Pending image preview */}
      <Show when={pendingImage()}>
        <div class="flex-shrink-0 px-3 py-1.5 border-t border-gray-100">
          <div class="relative inline-block">
            <img
              src={pendingImage()}
              alt="To upload"
              class="h-12 rounded-lg object-cover"
            />
            <button
              onClick={() => setPendingImage(undefined)}
              class="absolute -top-1 -right-1 w-4 h-4 bg-red-500 text-white rounded-full text-[10px] flex items-center justify-center"
            >
              &times;
            </button>
          </div>
        </div>
      </Show>

      {/* Gallery picker overlay */}
      <Show when={showGallery()}>
        <div class="flex-shrink-0 border-t border-gray-100 bg-gray-50 px-3 py-2 max-h-40 overflow-y-auto">
          <div class="flex items-center justify-between mb-1.5">
            <span class="text-[11px] font-medium text-gray-500 uppercase">
              Gallery
            </span>
            <button
              onClick={() => setShowGallery(false)}
              class="text-[11px] text-gray-400 hover:text-gray-600"
            >
              Cancel
            </button>
          </div>
          <Show when={galleryLoading()}>
            <div class="flex justify-center py-3">
              <LoadingSpinner size="sm" />
            </div>
          </Show>
          <Show when={!galleryLoading() && galleryPhotos().length === 0}>
            <p class="text-xs text-gray-400 text-center py-3">
              No photos yet
            </p>
          </Show>
          <div class="grid grid-cols-6 gap-1">
            <For each={galleryPhotos()}>
              {(photo) => (
                <button
                  onClick={() => selectGalleryPhoto(photo)}
                  class="aspect-square rounded-md overflow-hidden border-2 border-transparent hover:border-primary-500 transition-colors focus:outline-none focus:border-primary-500"
                >
                  <img
                    src={apiClient.getPhotoUrl(props.plantId, photo.id)}
                    alt={photo.originalFilename}
                    class="w-full h-full object-cover"
                    loading="lazy"
                  />
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>

      {/* Input area — compact */}
      <div class="coach-input-area flex-shrink-0 border-t border-gray-100 px-2 py-2 flex items-end gap-1.5 bg-white">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          class="hidden"
          onChange={handleFileSelect}
        />
        <button
          onClick={() => fileInputRef?.click()}
          class="flex-shrink-0 p-1.5 text-gray-400 hover:text-primary-600 transition-colors rounded-full hover:bg-gray-100"
          title="Photo"
        >
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </button>
        <button
          onClick={openGallery}
          class="flex-shrink-0 p-1.5 text-gray-400 hover:text-primary-600 transition-colors rounded-full hover:bg-gray-100"
          title="Gallery"
        >
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
        </button>
        <textarea
          value={input()}
          onInput={(e) => setInput(e.currentTarget.value)}
          onKeyDown={handleKeyDown}
          placeholder="Message..."
          rows={1}
          class="flex-1 resize-none rounded-2xl border border-gray-200 bg-gray-50 px-3 py-1.5 text-sm text-gray-900 focus:outline-none focus:ring-1 focus:ring-primary-500 focus:bg-white placeholder:text-gray-400 transition-colors"
        />
        <button
          onClick={handleSend}
          disabled={sending() || (!input().trim() && !pendingImage())}
          class="flex-shrink-0 p-1.5 text-white bg-primary-600 rounded-full disabled:opacity-40 disabled:cursor-not-allowed hover:bg-primary-700 transition-colors"
        >
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 12h14M12 5l7 7-7 7" />
          </svg>
        </button>
      </div>
    </div>
  );
};
