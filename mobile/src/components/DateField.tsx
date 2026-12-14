import { MaterialIcons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { makeStyles, radius } from '@/theme';
import { dateFull } from '@/utils/formatters';
import { useTheme } from '@/contexts/ThemeContext';

/**
 * Campo de data com o mesmo visual do GestureDetector + showDatePicker usado
 * em add_transaction_page.dart e add_operation_page.dart.
 */
export function DateField({
  value,
  onChange,
  maximumDate = new Date(),
  minimumDate = new Date(2000, 0, 1),
  placeholder = 'Selecione a data',
  error,
  onOpen,
}: {
  /** null mostra o placeholder até a pessoa escolher uma data. */
  value: Date | null;
  onChange: (date: Date) => void;
  maximumDate?: Date;
  minimumDate?: Date;
  placeholder?: string;
  error?: string | null;
  /** Chamado ao abrir o seletor — a tela usa para rolar até ele. */
  onOpen?: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const pickerValue = value ?? minimumDate;

  function openPicker() {
    // No iOS o spinner só avisa quando a data muda: sem isto, abrir e tocar
    // em "Concluir" deixaria o campo vazio mesmo com uma data à vista.
    if (value === null && Platform.OS === 'ios') onChange(pickerValue);
    setOpen(true);
    onOpen?.();
  }

  return (
    <>
      <Pressable style={[styles.field, error ? styles.fieldError : null]} onPress={openPicker}>
        <MaterialIcons name="calendar-today" size={18} color={colors.textMuted} />
        <Text style={[styles.text, value === null && styles.placeholder]}>
          {value ? dateFull(value) : placeholder}
        </Text>
        <MaterialIcons name="chevron-right" size={18} color={colors.textMuted} />
      </Pressable>
      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      {open ? (
        <DateTimePicker
          value={pickerValue}
          mode="date"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          maximumDate={maximumDate}
          minimumDate={minimumDate}
          onChange={(event, date) => {
            // No Android o picker é um diálogo: fecha sozinho ao escolher.
            if (Platform.OS === 'android') setOpen(false);
            if (event.type === 'set' && date) onChange(date);
            if (Platform.OS === 'ios' && event.type === 'dismissed') setOpen(false);
          }}
        />
      ) : null}

      {open && Platform.OS === 'ios' ? (
        <View style={styles.iosActions}>
          <Pressable onPress={() => setOpen(false)}>
            <Text style={styles.iosDone}>Concluir</Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );
}

const useStyles = makeStyles((colors) => ({
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 16,
    backgroundColor: colors.bg4,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  fieldError: { borderColor: colors.loss },
  text: { flex: 1, color: colors.textPrimary, fontSize: 14 },
  placeholder: { color: colors.textMuted },
  errorText: { marginTop: 8, color: colors.loss, fontSize: 12 },
  iosActions: { alignItems: 'flex-end', paddingVertical: 8 },
  iosDone: { color: colors.primary, fontSize: 14, fontWeight: '500' },
}));
