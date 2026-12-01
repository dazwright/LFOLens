#include "PluginProcessor.h"
#include "PluginEditor.h"
#include <algorithm>
#include <cmath>

/** Constructs the single unified LFO Lens stereo processor and caches LFO output parameters. */
LFOLensAudioProcessor::LFOLensAudioProcessor()
    : AudioProcessor (BusesProperties()
                          .withInput ("Input", juce::AudioChannelSet::stereo(), true)
                          .withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
      apvts (*this, nullptr, "LFOLensState", createParameterLayout())
{
    lastSentCcValues.fill (-1);
    lastSentCcNumbers.fill (-1);
    lastSentCcChannels.fill (-1);

    for (size_t i = 0; i < hostLfoOutParams.size(); ++i)
        hostLfoOutParams[i] = apvts.getParameter ("lfo" + juce::String (static_cast<int> (i + 1)) + "Out");
}

LFOLensAudioProcessor::~LFOLensAudioProcessor() = default;

/** Defines host-automatable global parameters plus 6 live LFO output parameters. */
juce::AudioProcessorValueTreeState::ParameterLayout LFOLensAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "wetDry", 1 },
        "Wet / Dry",
        juce::NormalisableRange<float> (0.0f, 1.0f, 0.001f),
        1.0f));

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "modDepth", 1 },
        "Mod Depth",
        juce::NormalisableRange<float> (0.0f, 2.0f, 0.01f),
        1.0f));

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "outputGain", 1 },
        "Output",
        juce::NormalisableRange<float> (0.0f, 1.0f, 0.001f),
        0.78f));

    for (int i = 1; i <= 6; ++i)
    {
        params.push_back (std::make_unique<juce::AudioParameterFloat> (
            juce::ParameterID { "lfo" + juce::String (i) + "Out", 1 },
            "LFO " + juce::String (i) + " Out",
            juce::NormalisableRange<float> (0.0f, 1.0f, 0.001f),
            0.5f));
    }

    return { params.begin(), params.end() };
}

/** Updates internal Filter/Gate/Pan/WetDry/Output enable flags and values atomically. */
void LFOLensAudioProcessor::setDspConfig (bool filterOn,
                                          int filterModeIdx,
                                          bool gateOn,
                                          bool panOn,
                                          float wetDry,
                                          float outGain) noexcept
{
    filterEnabled.store (filterOn, std::memory_order_relaxed);
    filterMode.store (juce::jlimit (0, 2, filterModeIdx), std::memory_order_relaxed);
    gateEnabled.store (gateOn, std::memory_order_relaxed);
    panEnabled.store (panOn, std::memory_order_relaxed);
    wetDryMix.store (juce::jlimit (0.0f, 1.0f, wetDry), std::memory_order_relaxed);
    outputGain.store (juce::jlimit (0.0f, 1.0f, outGain), std::memory_order_relaxed);
}

/** Updates the 60fps LFO-modulated internal DSP target values atomically. */
void LFOLensAudioProcessor::setModulatedInternalParams (float nextFilterCutoffNorm,
                                                        float nextFilterResoNorm,
                                                        float nextFilterDriveNorm,
                                                        float nextGateDepthNorm,
                                                        float nextGateFloorNorm,
                                                        float nextPanPosNorm,
                                                        float nextPanWidthNorm) noexcept
{
    filterCutoffNorm.store (juce::jlimit (0.0f, 1.0f, nextFilterCutoffNorm), std::memory_order_relaxed);
    filterResoNorm.store (juce::jlimit (0.0f, 1.0f, nextFilterResoNorm), std::memory_order_relaxed);
    filterDriveNorm.store (juce::jlimit (0.0f, 1.0f, nextFilterDriveNorm), std::memory_order_relaxed);
    gateDepthNorm.store (juce::jlimit (0.0f, 1.0f, nextGateDepthNorm), std::memory_order_relaxed);
    gateFloorNorm.store (juce::jlimit (0.0f, 1.0f, nextGateFloorNorm), std::memory_order_relaxed);
    panPosNorm.store (juce::jlimit (0.0f, 1.0f, nextPanPosNorm), std::memory_order_relaxed);
    panWidthNorm.store (juce::jlimit (0.0f, 1.0f, nextPanWidthNorm), std::memory_order_relaxed);
}

/** Pushes normalized 0..1 LFO 1..6 outputs to host-automatable parameters on the message thread. */
void LFOLensAudioProcessor::setHostLfoOutputs (const std::array<float, 6>& values01)
{
    for (size_t i = 0; i < hostLfoOutParams.size(); ++i)
    {
        if (auto* param = hostLfoOutParams[i])
        {
            const float clamped = juce::jlimit (0.0f, 1.0f, values01[i]);
            if (std::abs (param->getValue() - clamped) > 0.002f)
                param->setValueNotifyingHost (clamped);
        }
    }
}

/** Updates an outgoing MIDI CC modulation slot lock-free. */
void LFOLensAudioProcessor::updateMidiCcSlot (int slotIndex,
                                              bool active,
                                              int channel,
                                              int ccNumber,
                                              float value01) noexcept
{
    if (slotIndex < 0 || slotIndex >= kMaxMidiCcSlots)
        return;

    auto& slot = midiCcSlots[static_cast<size_t> (slotIndex)];
    slot.channel.store (juce::jlimit (1, 16, channel), std::memory_order_relaxed);
    slot.ccNumber.store (juce::jlimit (1, 119, ccNumber), std::memory_order_relaxed);
    slot.value01.store (juce::jlimit (0.0f, 1.0f, value01), std::memory_order_relaxed);
    slot.active.store (active, std::memory_order_release);
}

/** Marks all MIDI CC slots at or above activeCount as inactive. */
void LFOLensAudioProcessor::clearUnusedMidiCcSlots (int activeCount) noexcept
{
    const int start = juce::jlimit (0, kMaxMidiCcSlots, activeCount);
    for (int i = start; i < kMaxMidiCcSlots; ++i)
        midiCcSlots[static_cast<size_t> (i)].active.store (false, std::memory_order_release);
}

/** Arms a 1.2-second isolated MIDI CC Learn Pulse on the requested channel & CC number. */
void LFOLensAudioProcessor::triggerMidiCcLearnPulse (int channel, int ccNumber) noexcept
{
    pulseChannel.store (juce::jlimit (1, 16, channel), std::memory_order_relaxed);
    pulseCcNumber.store (juce::jlimit (1, 119, ccNumber), std::memory_order_relaxed);
    pulseRequested.store (true, std::memory_order_release);
}

/** Queues an immediate single MIDI CC message when the user tweaks a target knob manually. */
void LFOLensAudioProcessor::setManualMidiCcValue (int channel, int ccNumber, float value01) noexcept
{
    const int val7 = juce::jlimit (0, 127, static_cast<int> (std::lround (juce::jlimit (0.0f, 1.0f, value01) * 127.0f)));
    manualCcChannel.store (juce::jlimit (1, 16, channel), std::memory_order_relaxed);
    manualCcNumber.store (juce::jlimit (1, 119, ccNumber), std::memory_order_relaxed);
    manualCcValue.store (val7, std::memory_order_relaxed);
    manualCcPending.store (true, std::memory_order_release);
}

/** Returns the most recently observed incoming MIDI CC message from the audio thread. */
LFOLensAudioProcessor::IncomingMidiSnapshot LFOLensAudioProcessor::getLastIncomingMidi() const noexcept
{
    IncomingMidiSnapshot snap;
    snap.seq = incomingMidiSeq.load (std::memory_order_acquire);
    snap.channel = incomingMidiChannel.load (std::memory_order_relaxed);
    snap.cc = incomingMidiCc.load (std::memory_order_relaxed);
    snap.value = incomingMidiValue.load (std::memory_order_relaxed);
    return snap;
}

const juce::String LFOLensAudioProcessor::getName() const { return JucePlugin_Name; }
bool LFOLensAudioProcessor::acceptsMidi() const { return true; }
bool LFOLensAudioProcessor::producesMidi() const { return true; }
bool LFOLensAudioProcessor::isMidiEffect() const { return false; }
double LFOLensAudioProcessor::getTailLengthSeconds() const { return 0.0; }
int LFOLensAudioProcessor::getNumPrograms() { return 1; }
int LFOLensAudioProcessor::getCurrentProgram() { return 0; }
void LFOLensAudioProcessor::setCurrentProgram (int index) { juce::ignoreUnused (index); }
const juce::String LFOLensAudioProcessor::getProgramName (int index) { juce::ignoreUnused (index); return {}; }
void LFOLensAudioProcessor::changeProgramName (int index, const juce::String& newName) { juce::ignoreUnused (index, newName); }

/** Prepares DSP filter, dry blend buffer, and MIDI CC deduplication state for playback. */
void LFOLensAudioProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    currentSampleRate = sampleRate > 0.0 ? sampleRate : 44100.0;
    currentBlockSize = samplesPerBlock > 0 ? samplesPerBlock : 512;

    lastSentCcValues.fill (-1);
    lastSentCcNumbers.fill (-1);
    lastSentCcChannels.fill (-1);
    pulseActive = false;
    pulseSamplesRemaining = 0;

    const int numOut = std::max (2, getTotalNumOutputChannels());
    dryBuffer.setSize (numOut, currentBlockSize, false, true, true);

    juce::dsp::ProcessSpec spec;
    spec.sampleRate = currentSampleRate;
    spec.maximumBlockSize = static_cast<juce::uint32> (currentBlockSize);
    spec.numChannels = static_cast<juce::uint32> (numOut);
    svfFilter.prepare (spec);
    svfFilter.reset();

    smoothedGain = outputGain.load (std::memory_order_relaxed);
}

void LFOLensAudioProcessor::releaseResources() {}

/** Supports matched mono-in/mono-out or stereo-in/stereo-out bus layouts. */
bool LFOLensAudioProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    const auto mainOut = layouts.getMainOutputChannelSet();
    if (mainOut != juce::AudioChannelSet::mono() && mainOut != juce::AudioChannelSet::stereo())
        return false;

    return mainOut == layouts.getMainInputChannelSet();
}

/** Processes stereo internal DSP, observes incoming MIDI CC, and emits outgoing MIDI CC modulation. */
void LFOLensAudioProcessor::processBlock (juce::AudioBuffer<float>& buffer,
                                          juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    if (auto* playHead = getPlayHead())
    {
        if (const auto pos = playHead->getPosition())
        {
            if (const auto bpmOpt = pos->getBpm())
            {
                if (*bpmOpt >= 20.0 && *bpmOpt <= 300.0)
                    hostBpm.store (*bpmOpt, std::memory_order_relaxed);
            }
        }
    }

    for (const auto metadata : midiMessages)
    {
        const auto msg = metadata.getMessage();
        if (msg.isController())
        {
            incomingMidiChannel.store (msg.getChannel(), std::memory_order_relaxed);
            incomingMidiCc.store (msg.getControllerNumber(), std::memory_order_relaxed);
            incomingMidiValue.store (msg.getControllerValue(), std::memory_order_relaxed);
            incomingMidiSeq.fetch_add (1, std::memory_order_release);
        }
    }

    const int numSamples = buffer.getNumSamples();

    if (pulseRequested.exchange (false, std::memory_order_acq_rel))
    {
        pulseTotalSamples = std::max (1, static_cast<int> (currentSampleRate * 1.2));
        pulseSamplesRemaining = pulseTotalSamples;
        pulseLastValue = -1;
        pulseActive = true;
    }

    if (pulseActive)
    {
        const int ch = pulseChannel.load (std::memory_order_relaxed);
        const int cc = pulseCcNumber.load (std::memory_order_relaxed);
        const float progress = 1.0f - (static_cast<float> (pulseSamplesRemaining)
                                       / static_cast<float> (std::max (1, pulseTotalSamples)));
        const float wave = 0.5f - 0.5f * std::cos (progress * juce::MathConstants<float>::twoPi);
        const int val7 = juce::jlimit (0, 127, static_cast<int> (std::lround (wave * 127.0f)));

        if (val7 != pulseLastValue)
        {
            midiMessages.addEvent (juce::MidiMessage::controllerEvent (ch, cc, val7), 0);
            pulseLastValue = val7;
        }

        pulseSamplesRemaining -= std::max (1, numSamples);
        if (pulseSamplesRemaining <= 0)
            pulseActive = false;
    }
    else
    {
        if (manualCcPending.exchange (false, std::memory_order_acq_rel))
        {
            const int ch = manualCcChannel.load (std::memory_order_relaxed);
            const int cc = manualCcNumber.load (std::memory_order_relaxed);
            const int val7 = manualCcValue.load (std::memory_order_relaxed);
            midiMessages.addEvent (juce::MidiMessage::controllerEvent (ch, cc, val7), 0);
        }

        for (int i = 0; i < kMaxMidiCcSlots; ++i)
        {
            const auto idx = static_cast<size_t> (i);
            auto& slot = midiCcSlots[idx];
            if (! slot.active.load (std::memory_order_acquire))
            {
                lastSentCcValues[idx] = -1;
                continue;
            }

            const int ch = slot.channel.load (std::memory_order_relaxed);
            const int cc = slot.ccNumber.load (std::memory_order_relaxed);
            const float v = slot.value01.load (std::memory_order_relaxed);
            const int val7 = juce::jlimit (0, 127, static_cast<int> (std::lround (v * 127.0f)));

            if (val7 != lastSentCcValues[idx] || cc != lastSentCcNumbers[idx] || ch != lastSentCcChannels[idx])
            {
                midiMessages.addEvent (juce::MidiMessage::controllerEvent (ch, cc, val7), 0);
                lastSentCcValues[idx] = val7;
                lastSentCcNumbers[idx] = cc;
                lastSentCcChannels[idx] = ch;
            }
        }
    }

    const int totalNumInputChannels = getTotalNumInputChannels();
    const int totalNumOutputChannels = getTotalNumOutputChannels();

    for (int ch = totalNumInputChannels; ch < totalNumOutputChannels; ++ch)
        buffer.clear (ch, 0, numSamples);

    if (numSamples <= 0)
        return;

    const int copyChannels = std::min (buffer.getNumChannels(), dryBuffer.getNumChannels());
    const int copySamples = std::min (numSamples, dryBuffer.getNumSamples());
    for (int ch = 0; ch < copyChannels; ++ch)
        dryBuffer.copyFrom (ch, 0, buffer, ch, 0, copySamples);

    if (filterEnabled.load (std::memory_order_relaxed))
    {
        const int mode = filterMode.load (std::memory_order_relaxed);
        svfFilter.setType (mode == 1
                               ? juce::dsp::StateVariableTPTFilterType::bandpass
                               : (mode == 2 ? juce::dsp::StateVariableTPTFilterType::highpass
                                            : juce::dsp::StateVariableTPTFilterType::lowpass));

        const float cutNorm = filterCutoffNorm.load (std::memory_order_relaxed);
        const float hz = 75.0f * std::pow (12000.0f / 75.0f, cutNorm);
        const float maxSafeHz = static_cast<float> (currentSampleRate * 0.45);
        svfFilter.setCutoffFrequency (juce::jlimit (25.0f, maxSafeHz, hz));

        const float reso = 0.707f + filterResoNorm.load (std::memory_order_relaxed) * 7.5f;
        svfFilter.setResonance (reso);

        const float drive = 1.0f + filterDriveNorm.load (std::memory_order_relaxed) * 4.5f;
        const int numCh = buffer.getNumChannels();
        for (int ch = 0; ch < numCh; ++ch)
        {
            auto* data = buffer.getWritePointer (ch);
            for (int i = 0; i < numSamples; ++i)
            {
                const float driven = drive > 1.02f ? std::tanh (data[i] * drive) / std::tanh (drive) : data[i];
                data[i] = svfFilter.processSample (ch, driven);
            }
        }
    }

    if (gateEnabled.load (std::memory_order_relaxed))
    {
        const float depth = gateDepthNorm.load (std::memory_order_relaxed);
        const float floorVal = gateFloorNorm.load (std::memory_order_relaxed);
        const float gateGain = floorVal + (1.0f - floorVal) * depth;
        buffer.applyGain (gateGain);
    }

    if (panEnabled.load (std::memory_order_relaxed) && buffer.getNumChannels() >= 2)
    {
        const float pan = (panPosNorm.load (std::memory_order_relaxed) * 2.0f - 1.0f)
                          * panWidthNorm.load (std::memory_order_relaxed);
        const float angle = (juce::jlimit (-1.0f, 1.0f, pan) + 1.0f) * 0.25f * juce::MathConstants<float>::pi;
        const float gainL = std::cos (angle) * 1.41421356f;
        const float gainR = std::sin (angle) * 1.41421356f;
        buffer.applyGain (0, 0, numSamples, gainL);
        buffer.applyGain (1, 0, numSamples, gainR);
    }

    const float wet = wetDryMix.load (std::memory_order_relaxed);
    if (wet < 0.999f)
    {
        const float dry = 1.0f - wet;
        for (int ch = 0; ch < copyChannels; ++ch)
        {
            auto* wetPtr = buffer.getWritePointer (ch);
            const auto* dryPtr = dryBuffer.getReadPointer (ch);
            for (int i = 0; i < copySamples; ++i)
                wetPtr[i] = dryPtr[i] * dry + wetPtr[i] * wet;
        }
    }

    const float targetGain = outputGain.load (std::memory_order_relaxed);
    if (std::abs (targetGain - smoothedGain) > 1.0e-5f)
    {
        buffer.applyGainRamp (0, numSamples, smoothedGain, targetGain);
        smoothedGain = targetGain;
    }
    else if (std::abs (targetGain - 1.0f) > 1.0e-5f)
    {
        buffer.applyGain (targetGain);
    }

    const float rmsL = buffer.getNumChannels() > 0 ? buffer.getRMSLevel (0, 0, numSamples) : 0.0f;
    const float rmsR = buffer.getNumChannels() > 1 ? buffer.getRMSLevel (1, 0, numSamples) : rmsL;
    const float pkL = buffer.getNumChannels() > 0 ? buffer.getMagnitude (0, 0, numSamples) : 0.0f;
    const float pkR = buffer.getNumChannels() > 1 ? buffer.getMagnitude (1, 0, numSamples) : pkL;

    vuLeft.store (juce::jlimit (0.0f, 1.0f, std::sqrt (rmsL * 2.2f)), std::memory_order_relaxed);
    vuRight.store (juce::jlimit (0.0f, 1.0f, std::sqrt (rmsR * 2.2f)), std::memory_order_relaxed);
    peakLeft.store (pkL > 0.92f, std::memory_order_relaxed);
    peakRight.store (pkR > 0.92f, std::memory_order_relaxed);
}

bool LFOLensAudioProcessor::hasEditor() const { return true; }
juce::AudioProcessorEditor* LFOLensAudioProcessor::createEditor() { return new LFOLensAudioProcessorEditor (*this); }

void LFOLensAudioProcessor::getStateInformation (juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    if (const auto xml = state.createXml())
        copyXmlToBinary (*xml, destData);
}

void LFOLensAudioProcessor::setStateInformation (const void* data, int sizeInBytes)
{
    if (const auto xmlState = getXmlFromBinary (data, sizeInBytes))
    {
        if (xmlState->hasTagName (apvts.state.getType()))
            apvts.replaceState (juce::ValueTree::fromXml (*xmlState));
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new LFOLensAudioProcessor();
}
