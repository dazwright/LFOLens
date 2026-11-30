#pragma once

#include "PluginProcessor.h"
#include <juce_gui_extra/juce_gui_extra.h>
#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

class LFOLensAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                          private juce::Timer
{
public:
    explicit LFOLensAudioProcessorEditor (LFOLensAudioProcessor& processorRef);
    ~LFOLensAudioProcessorEditor() override;

    void paint (juce::Graphics& g) override;
    void resized() override;

private:
    struct EmbeddedAsset
    {
        std::vector<std::byte> bytes;
        juce::String mimeType;
    };

    class HostedPluginWindow final : public juce::DocumentWindow
    {
    public:
        HostedPluginWindow (const juce::String& title,
                            juce::AudioProcessorEditor* contentEditor,
                            std::function<void()> onCloseCallback)
            : DocumentWindow (title,
                              juce::Colour (0xff12151a),
                              DocumentWindow::closeButton | DocumentWindow::minimiseButton),
              onClose (std::move (onCloseCallback))
        {
            setUsingNativeTitleBar (true);
            setContentOwned (contentEditor, true);
            setResizable (contentEditor->isResizable(), false);
            centreWithSize (getWidth(), getHeight());
            setVisible (true);
        }

        void closeButtonPressed() override
        {
            if (onClose)
                onClose();
        }

    private:
        std::function<void()> onClose;
        JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (HostedPluginWindow)
    };

    void timerCallback() override;

    void handleWebRequest (const juce::var& message);
    void handleModFrame (const juce::var& message);
    void sendResponse (const juce::var& requestId, bool ok, const juce::var& data, const juce::String& error = {});

    void startPluginScan (bool forceRescan);
    void stepPluginScan();
    void openHostedPluginEditorWindow();
    void closeHostedPluginEditorWindow();

    static juce::var createHostInfoVar();
    static std::unordered_map<std::string, EmbeddedAsset> loadEmbeddedWebAssets();
    std::optional<juce::WebBrowserComponent::Resource> getResource (const juce::String& url) const;
    static juce::String getMimeTypeForExtension (const juce::String& extension);
    static juce::WebBrowserComponent::Options createWebViewOptions (LFOLensAudioProcessorEditor& editor);

    LFOLensAudioProcessor& audioProcessor;
    std::unordered_map<std::string, EmbeddedAsset> assetCache;
    juce::WebBrowserComponent webView;

    std::unique_ptr<HostedPluginWindow> hostedWindow;
    std::unique_ptr<juce::PluginDirectoryScanner> activeScanner;
    int scanFormatIndex = 0;
    bool pageReady = false;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (LFOLensAudioProcessorEditor)
};
